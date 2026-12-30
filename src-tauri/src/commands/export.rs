use crate::commands::project::require_target_project_id;
use crate::db::{BallStatusSample, DuckDb, SqliteDb};
use crate::error::{AppError, AppResult};
use crate::models::{Annotation, ProviderExportFile, ProviderExportKind, TeamSide};
use crate::provider_export::{export_active_provider_data, is_databallpy_type, joined_event_ids};
use crate::utils::fs::write_atomically;
use crate::utils::path::{from_project_relative, validate_parent_path, validate_path};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use specta::Type;
use std::collections::{BTreeSet, HashMap};
use std::io::Write;
use std::path::Path;
use tauri::Manager;

pub mod annotation_list;

/// Absolute export time for a frame, taken from the adapter's own wall clock.
///
/// Falls back to the relative timestamp for a dataset with no clock that can
/// be read as an instant: a CSV import whose source column held relative
/// seconds, or a provider whose stamps are local time (`utc_wall_clock` is
/// false), which Unix seconds would silently present as UTC.
fn absolute_timestamp_sec(frame: &crate::models::TrackingFrame, utc_wall_clock: bool) -> f64 {
    frame
        .attributes
        .get(crate::db::ABSOLUTE_TIMESTAMP_ATTRIBUTE)
        .filter(|_| utc_wall_clock)
        .and_then(|value| value.parse::<f64>().ok())
        .map(|milliseconds| milliseconds / 1000.0)
        .unwrap_or(frame.timestamp)
}

fn is_json_output(path: &Path) -> bool {
    path.extension()
        .map(|ext| ext.eq_ignore_ascii_case("json"))
        .unwrap_or(false)
}

/// Sync parameters bundled together so `write_fused_export` doesn't exceed
/// clippy's 7-argument cap. Fields keep their original semantic names.
pub struct ExportSyncParams {
    pub sync_offset_ms: f64,
    pub drift_rate: f64,
    /// How the project video's frame numbers map to seconds.
    pub clock: VideoClock,
}

/// How annotation frame numbers become video seconds — the same mapping the
/// player used when the annotation was recorded.
///
/// Annotation frames are positions in the player's PTS frame index whenever it
/// has one (`frameOfTime` in `frameNav.ts`). On a variable-frame-rate video
/// those positions are not `n / fps`: a phone recording measured 229 ms apart
/// at worst, several tracking rows. So a non-uniform cached index is followed
/// exactly; a missing or uniform one keeps the linear mapping.
#[derive(Debug, Clone, PartialEq)]
pub enum VideoClock {
    Linear { fps: f64 },
    Pts { pts_ms: Vec<i64>, fps: f64 },
}

impl VideoClock {
    /// Largest deviation (ms) from `i / fps` a PTS index may show and still
    /// count as uniform. PTS are stored in whole milliseconds, so a 29.97 fps
    /// index is up to 0.5 ms off `i / fps`; following it would change every
    /// constant-frame-rate NTSC export by rounding alone.
    const UNIFORM_TOLERANCE_MS: f64 = 1.0;

    pub fn linear(fps: f64) -> Self {
        Self::Linear { fps }
    }

    /// Choose the clock for a video from its cached frame index, if any.
    ///
    /// `video_fps` is the rate the player reports; it is the linear rate when
    /// there is no index, and stands in for the rate of an index that carries
    /// none.
    pub fn resolve(
        index: Option<crate::commands::frame_index::FrameIndex>,
        video_fps: f64,
    ) -> Self {
        let Some(index) = index.filter(|index| !index.pts_ms.is_empty()) else {
            return Self::linear(video_fps);
        };
        let fps = if index.fps.is_finite() && index.fps > 0.0 {
            index.fps
        } else {
            video_fps
        };
        let uniform = fps > 0.0
            && index.pts_ms.iter().enumerate().all(|(position, pts)| {
                (*pts as f64 - position as f64 * 1000.0 / fps).abs() <= Self::UNIFORM_TOLERANCE_MS
            });
        if uniform {
            // At the rate the index was just found uniform at, which is the
            // rate the player numbered these frames at. `video_fps` is 30
            // until the player has loaded the video, whatever the video is.
            Self::linear(fps)
        } else {
            Self::Pts {
                pts_ms: index.pts_ms,
                fps,
            }
        }
    }

    /// The nominal rate: linear rate, or the index's rate for extrapolation.
    pub fn fps(&self) -> f64 {
        match self {
            Self::Linear { fps } | Self::Pts { fps, .. } => *fps,
        }
    }

    fn is_usable(&self) -> bool {
        self.fps().is_finite() && self.fps() > 0.0
    }

    /// The frame the player shows at `seconds`, as `frameOfTime` in
    /// `frameNav.ts`; keep the two in step.
    pub fn frame_at_seconds(&self, seconds: f64) -> i64 {
        let seconds = seconds.max(0.0);
        match self {
            Self::Linear { fps } => (seconds * fps).floor() as i64,
            Self::Pts { pts_ms, .. } => {
                // Last frame not after it; 0.5 ms allows for whole-ms PTS.
                let target_ms = seconds * 1000.0 + 0.5;
                pts_ms
                    .partition_point(|pts| (*pts as f64) <= target_ms)
                    .saturating_sub(1) as i64
            }
        }
    }

    /// Presentation time in seconds of video frame `frame`.
    ///
    /// Past the last indexed frame the index is extrapolated at its rate, so a
    /// range ending on the frame after the last still reaches it. This is the
    /// player's mapping too (`presentationTimeOfFrame` in `frameNav.ts`); keep
    /// the two in step. Frames before 0 stay linear (negative), outside every
    /// extent.
    pub fn seconds_of_frame(&self, frame: f64) -> f64 {
        match self {
            Self::Linear { fps } => frame / fps,
            Self::Pts { pts_ms, fps } => {
                if frame < 0.0 {
                    return frame / fps;
                }
                let last = pts_ms.len() - 1;
                let position = frame.floor();
                if (position as usize) <= last {
                    pts_ms[position as usize] as f64 / 1000.0
                } else {
                    pts_ms[last] as f64 / 1000.0 + (frame - last as f64) / fps
                }
            }
        }
    }
}

#[derive(Debug)]
struct SyncedProviderEvent {
    event_id: i64,
    event_type: String,
    sync_confidence: Option<f64>,
}

#[derive(Debug, Default)]
struct ProviderEventCells {
    databallpy_event: Option<String>,
    event_id: Option<i64>,
    sync_certainty: Option<f64>,
    databallpro_event: Option<String>,
    databallpro_event_ids: Option<String>,
}

#[derive(Debug, Clone, Copy, Default)]
struct BallMotionCells {
    vx: Option<f64>,
    vy: Option<f64>,
    velocity: Option<f64>,
    ax: Option<f64>,
    ay: Option<f64>,
    acceleration: Option<f64>,
}

#[derive(Debug, Clone, Copy)]
struct PreviousBallMotion {
    period_id: i32,
    timestamp: f64,
    x: f64,
    y: f64,
    vx: Option<f64>,
    vy: Option<f64>,
}

fn active_provider_events_by_frame(
    project_db: &DuckDb,
    project_id: &str,
) -> AppResult<Option<HashMap<i32, Vec<SyncedProviderEvent>>>> {
    let Some(dataset_id) = project_db.active_provider_dataset_id(project_id)? else {
        return Ok(None);
    };

    project_db.with_conn(|connection| {
        let mut statement = connection
            .prepare(
                "SELECT event.frame_id, event.event_id, event.event_type,
                        event.sync_confidence
                   FROM provider_events AS event
                  WHERE event.project_id = ? AND event.dataset_id = ?
                    AND event.frame_id IS NOT NULL
                  ORDER BY event.frame_id, event.event_id",
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
        let rows = statement
            .query_map(duckdb::params![project_id, dataset_id], |row| {
                Ok((
                    row.get::<_, i32>(0)?,
                    SyncedProviderEvent {
                        event_id: row.get(1)?,
                        event_type: row.get(2)?,
                        sync_confidence: row.get(3)?,
                    },
                ))
            })
            .map_err(|error| AppError::Database(error.to_string()))?;

        let mut events_by_frame = HashMap::<i32, Vec<SyncedProviderEvent>>::new();
        for row in rows {
            let (frame_id, event) = row.map_err(|error| AppError::Database(error.to_string()))?;
            events_by_frame.entry(frame_id).or_default().push(event);
        }
        Ok(Some(events_by_frame))
    })
}

fn provider_event_cells(events: &[SyncedProviderEvent]) -> ProviderEventCells {
    let databallpy_event = events
        .iter()
        .filter(|event| is_databallpy_type(&event.event_type))
        .map(|event| event.event_type.as_str())
        .collect::<Vec<_>>()
        .join(";");
    let databallpro_event = events
        .iter()
        .map(|event| event.event_type.as_str())
        .collect::<Vec<_>>()
        .join(";");
    let databallpro_event_ids = joined_event_ids(events.iter().map(|event| event.event_id));

    let databallpy_link = events
        .iter()
        .find(|event| is_databallpy_type(&event.event_type));
    ProviderEventCells {
        databallpy_event: (!databallpy_event.is_empty()).then_some(databallpy_event),
        event_id: databallpy_link.map(|event| event.event_id),
        sync_certainty: databallpy_link.and_then(|event| event.sync_confidence),
        databallpro_event: (!databallpro_event.is_empty()).then_some(databallpro_event),
        databallpro_event_ids,
    }
}

/// Ball velocity and acceleration by previous-frame finite differences,
/// advanced one frame at a time so a streamed export can carry the previous
/// sample across window boundaries.
#[derive(Debug, Default)]
struct BallMotionTracker {
    previous: Option<PreviousBallMotion>,
}

impl BallMotionTracker {
    /// Motion cells of `frame`, which must follow the previously advanced
    /// frame in frame-id order.
    fn advance(&mut self, frame: &crate::models::TrackingFrame) -> BallMotionCells {
        let period_id = frame
            .attributes
            .get("period_id")
            .and_then(|value| value.parse::<i32>().ok())
            .unwrap_or_default();
        let mut cells = BallMotionCells::default();
        let Some(ball) = frame.ball.as_ref() else {
            self.previous = None;
            return cells;
        };
        if let Some(prior) = self
            .previous
            .filter(|prior| prior.period_id == period_id && frame.timestamp > prior.timestamp)
        {
            let seconds = frame.timestamp - prior.timestamp;
            let vx = (ball.x - prior.x) / seconds;
            let vy = (ball.y - prior.y) / seconds;
            // Same rule as `tracking_data.csv`: a jump no kick explains leaves
            // its speed, and the accelerations either side of it, empty.
            if vx.hypot(vy) <= crate::db::BALL_SPEED_MAX_MS {
                cells.vx = Some(vx);
                cells.vy = Some(vy);
                cells.velocity = Some(vx.hypot(vy));
                if let (Some(previous_vx), Some(previous_vy)) = (prior.vx, prior.vy) {
                    let ax = (vx - previous_vx) / seconds;
                    let ay = (vy - previous_vy) / seconds;
                    cells.ax = Some(ax);
                    cells.ay = Some(ay);
                    cells.acceleration = Some(ax.hypot(ay));
                }
            }
        }
        self.previous = Some(PreviousBallMotion {
            period_id,
            timestamp: frame.timestamp,
            x: ball.x,
            y: ball.y,
            vx: cells.vx,
            vy: cells.vy,
        });
        cells
    }
}

/// Frames per window of the streamed fused export. A full match is ~170k
/// frames; loading it whole peaked at 1.2–1.4 GB.
const FUSED_EXPORT_WINDOW_FRAMES: usize = 5_000;

/// The active dataset's tracking frames in frame-id order, read one bounded
/// window at a time.
struct WindowedFrames<'a> {
    project_db: &'a DuckDb,
    project_id: &'a str,
    windows: std::slice::Iter<'a, (i64, i64)>,
    current: std::vec::IntoIter<crate::models::TrackingFrame>,
}

impl<'a> WindowedFrames<'a> {
    fn new(project_db: &'a DuckDb, project_id: &'a str, windows: &'a [(i64, i64)]) -> Self {
        Self {
            project_db,
            project_id,
            windows: windows.iter(),
            current: Vec::new().into_iter(),
        }
    }
}

impl Iterator for WindowedFrames<'_> {
    type Item = AppResult<crate::models::TrackingFrame>;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            if let Some(frame) = self.current.next() {
                return Some(Ok(frame));
            }
            let &(first, last) = self.windows.next()?;
            match self
                .project_db
                .get_imported_tracking_frames_between(self.project_id, first, last)
            {
                Ok(frames) => self.current = frames.into_iter(),
                Err(error) => return Some(Err(error)),
            }
        }
    }
}

/// Column prefix for a player in a dataset that predates the provider
/// pipeline and therefore has no column layout to read.
fn legacy_player_prefix(team_id: &str, player_id: &str) -> String {
    if player_id.starts_with(team_id) {
        player_id.to_string()
    } else {
        format!("{team_id}_{player_id}")
    }
}

/// The fused export's player column prefix.
///
/// Delegates to `provider_export`'s layout so the fused and provider exports
/// name the same player identically and can be joined on column name.
fn player_prefix(
    layout: Option<&crate::provider_export::PlayerColumnLayout>,
    team_id: &str,
    player_id: &str,
) -> String {
    layout
        .and_then(|layout| layout.prefix_of(team_id, player_id))
        .map(str::to_string)
        .unwrap_or_else(|| legacy_player_prefix(team_id, player_id))
}

/// Map every annotation onto the tracking frames it is active on.
///
/// `frame_timestamps` are the tracking rows' data-clock timestamps in seconds,
/// in row order. The returned vector is parallel to it: `by_frame[i]` holds the
/// indices into `annotations` that are active on row `i`.
///
/// Each annotation is converted to the data clock once. A point annotation
/// attaches to the single row whose span `[t_k, t_k+1)` contains it, so it lands
/// on exactly one row at any video/tracking cadence ratio (rounding tracking
/// rows onto video frames instead would leave some video frames unreachable —
/// one in six for 30 fps video against 25 Hz tracking). A range is active on
/// every row whose own time falls inside it.
fn annotations_by_frame_index(
    frame_timestamps: &[f64],
    annotations: &[Annotation],
    offset_sec: f64,
    drift: f64,
    clock: &VideoClock,
) -> Vec<Vec<usize>> {
    let mut by_frame: Vec<Vec<usize>> = vec![Vec::new(); frame_timestamps.len()];
    if frame_timestamps.is_empty() || annotations.is_empty() || !clock.is_usable() {
        return by_frame;
    }

    // Frames arrive ordered by frame_id, which is normally also time order, but
    // the binary searches below must not depend on that holding. Sorting an
    // index once keeps the mapping correct either way.
    let mut order: Vec<usize> = (0..frame_timestamps.len()).collect();
    order.sort_by(|a, b| {
        frame_timestamps[*a]
            .partial_cmp(&frame_timestamps[*b])
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let sorted_ts: Vec<f64> = order.iter().map(|i| frame_timestamps[*i]).collect();

    // T_data = T_video * driftRate + syncOffset  (inverse of the read path).
    let to_data_time =
        |video_frame: f64| -> f64 { clock.seconds_of_frame(video_frame) * drift + offset_sec };

    // How far past the final sample a point annotation may still attach. Using
    // the last observed interval keeps this in the tracking cadence rather than
    // the video's; a single-frame dataset falls back to one video frame.
    let trailing_span = if sorted_ts.len() >= 2 {
        sorted_ts[sorted_ts.len() - 1] - sorted_ts[sorted_ts.len() - 2]
    } else {
        drift / clock.fps()
    };

    for (annotation_index, annotation) in annotations.iter().enumerate() {
        let start = annotation.start_frame as f64;
        let end = annotation.end_frame.unwrap_or(annotation.start_frame) as f64;

        if end > start {
            // Range: every row whose own time falls in [start, end).
            let from = to_data_time(start);
            let until = to_data_time(end);
            let lo = sorted_ts.partition_point(|ts| *ts < from);
            let hi = sorted_ts.partition_point(|ts| *ts < until);
            for slot in &order[lo..hi] {
                by_frame[*slot].push(annotation_index);
            }
        } else {
            // Point: the one row whose span contains it.
            let at = to_data_time(start);
            let after = sorted_ts.partition_point(|ts| *ts <= at);
            if after == 0 {
                // Before the tracking extent starts.
                continue;
            }
            let position = after - 1;
            if position == sorted_ts.len() - 1 && at - sorted_ts[position] >= trailing_span {
                // Past the end of the extent, not merely inside the last row.
                continue;
            }
            by_frame[order[position]].push(annotation_index);
        }
    }

    by_frame
}

/// Every annotation of `project_id`, in a deterministic order.
///
/// Ties on `start_frame` are broken by end and id so that two annotations
/// sharing a start frame always join in the same order in the `"; "` columns,
/// export after export.
fn load_project_annotations(
    sqlite_conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<Annotation>> {
    let mut stmt = sqlite_conn.prepare(&format!(
        "SELECT {} FROM annotations WHERE project_id = ?
         ORDER BY start_frame, COALESCE(end_frame, start_frame), id",
        super::annotation::ANNOTATION_COLUMNS
    ))?;

    let annotations_iter = stmt.query_map([project_id], super::annotation::annotation_from_row)?;

    let mut annotations = Vec::new();
    for ann in annotations_iter {
        annotations.push(ann?);
    }
    Ok(annotations)
}

/// What a fused export wrote, so the dialog can say what the file left out.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FusedExportSummary {
    /// Tracking rows written.
    pub row_count: u32,
    /// Annotations outside the tracking extent, which no row could carry.
    pub dropped_annotations: u32,
}

/// Write the fused (tracking + annotations) export.
///
/// Takes the annotations already read rather than a SQLite connection, so the
/// caller can release the project database before the multi-second DuckDB
/// read and file write begin. The file is written atomically: a failure leaves
/// any previous export at `output_path` untouched.
///
/// Tracking is streamed in frame windows: a first pass collects the header
/// columns and every row's timestamp (the annotation mapping needs the whole
/// timeline), the second writes rows window by window. Memory is bounded by
/// one window, not the match.
pub fn write_fused_export(
    project_db: &DuckDb,
    annotations: &[Annotation],
    output_path: &Path,
    project_id: &str,
    sync: &ExportSyncParams,
) -> AppResult<FusedExportSummary> {
    write_fused_export_windowed(
        project_db,
        annotations,
        output_path,
        project_id,
        sync,
        FUSED_EXPORT_WINDOW_FRAMES,
    )
}

fn write_fused_export_windowed(
    project_db: &DuckDb,
    annotations: &[Annotation],
    output_path: &Path,
    project_id: &str,
    sync: &ExportSyncParams,
    frames_per_window: usize,
) -> AppResult<FusedExportSummary> {
    let ExportSyncParams {
        sync_offset_ms,
        drift_rate,
        ref clock,
    } = *sync;
    let video_fps = clock.fps();
    let windows = project_db.imported_tracking_frame_windows(project_id, frames_per_window)?;
    if windows.is_empty() {
        return Err(AppError::Validation(
            "No tracking data found to export".into(),
        ));
    }
    let provider_events_by_frame = active_provider_events_by_frame(project_db, project_id)?;
    let provider_player_prefixes =
        crate::provider_export::active_player_column_layout(project_db, project_id)?;
    let is_native_provider = provider_events_by_frame.is_some();
    // A CSV import has no provider dataset and keeps whatever clock it carries.
    let utc_wall_clock =
        crate::provider_export::active_dataset_has_utc_wall_clock(project_db, project_id)?
            .unwrap_or(true);

    // Pass 1: header columns (players & attributes) and every row's time.
    let mut timestamps = Vec::new();
    let mut unique_players = BTreeSet::new();
    let mut unique_attributes = BTreeSet::new();

    for frame in WindowedFrames::new(project_db, project_id, &windows) {
        let frame = frame?;
        timestamps.push(frame.timestamp);
        for player in &frame.players {
            unique_players.insert(player_prefix(
                provider_player_prefixes.as_ref(),
                &player.team_id,
                &player.player_id,
            ));
        }
        for key in frame.attributes.into_keys() {
            // Absolute time already has its own `Timestamp_Absolute` column, and
            // the rotation only tells the pitch panel how to draw.
            if key == crate::db::ABSOLUTE_TIMESTAMP_ATTRIBUTE
                || key == crate::db::SOURCE_ROTATED_ATTRIBUTE
            {
                continue;
            }
            unique_attributes.insert(key);
        }
    }

    let annotation_count = annotations.len();
    let frame_count = timestamps.len();
    log::info!("Export: Found {annotation_count} annotations, {frame_count} tracking frames");

    let offset_sec = sync_offset_ms / 1000.0;
    let effective_drift = if drift_rate > 0.0 { drift_rate } else { 1.0 };

    if let (Some(first_ts), Some(last_ts)) =
        (timestamps.first().copied(), timestamps.last().copied())
    {
        // T_video = (T_data - syncOffset) / driftRate
        let first_video_frame =
            (((first_ts - offset_sec) / effective_drift) * video_fps).round() as i64;
        let last_video_frame =
            (((last_ts - offset_sec) / effective_drift) * video_fps).round() as i64;

        log::info!(
            "Tracking data: first_ts={first_ts:.3}s (video_frame={first_video_frame}), last_ts={last_ts:.3}s (video_frame={last_video_frame})"
        );
        log::info!(
            "Sync offset: {sync_offset_ms}ms, drift_rate: {drift_rate:.4}, video_fps: {video_fps}"
        );
    }

    // Which annotations are active on which tracking row. Resolved once for the
    // whole export instead of re-tested per (frame, annotation) pair: the old
    // closure was O(frames x annotations) and recomputed the row's video time
    // inside the annotation loop, where it does not vary.
    let annotation_slots =
        annotations_by_frame_index(&timestamps, annotations, offset_sec, effective_drift, clock);

    let matched_annotations: std::collections::HashSet<usize> =
        annotation_slots.iter().flatten().copied().collect();
    let dropped_annotations = annotation_count - matched_annotations.len();
    if dropped_annotations > 0 {
        // Annotations outside the tracking extent have nowhere to go. The
        // summary reports the count to the user; the log keeps the context.
        log::warn!(
            "Export: {dropped_annotations} of {annotation_count} annotations fall outside the tracking extent and are not in the output"
        );
    }

    // Helper: resolve active annotations for a given tracking row.
    let qualifier_columns = QualifierColumns::of(annotations);
    let resolve_annotations = |frame_index: usize| -> AnnotationCells {
        AnnotationCells::collect(
            annotation_slots
                .get(frame_index)
                .into_iter()
                .flatten()
                .filter_map(|annotation_index| annotations.get(*annotation_index)),
            &qualifier_columns,
        )
    };

    let mut header: Vec<String> = [
        "Frame",
        "Timestamp_Absolute",
        "Timestamp",
        "Ball_X",
        "Ball_Y",
        "Ball_Z",
    ]
    .map(str::to_string)
    .into();
    if is_native_provider {
        header.extend(
            [
                "ball_vx",
                "ball_vy",
                "ball_velocity",
                "ball_ax",
                "ball_ay",
                "ball_acceleration",
            ]
            .map(str::to_string),
        );
    }
    for prefix in &unique_players {
        header.push(format!("{prefix}_X"));
        header.push(format!("{prefix}_Y"));
    }
    header.extend(unique_attributes.iter().cloned());
    if provider_events_by_frame.is_some() {
        header.extend(
            [
                "databallpy_event",
                "event_id",
                "sync_certainty",
                "databallpro_event",
                "databallpro_event_ids",
            ]
            .map(str::to_string),
        );
    }
    header.extend(
        [
            "Annotation_Category",
            "Annotation_Subcategory",
            "Annotation_Label",
            "Annotation_Notes",
            "Annotation_Team",
        ]
        .map(str::to_string),
    );
    header.extend(qualifier_columns.headers());

    // Pass 2: one row of cells per frame, in `header` order, window by window.
    let mut ball_motion = BallMotionTracker::default();
    let rows = WindowedFrames::new(project_db, project_id, &windows)
        .enumerate()
        .map(|(frame_index, frame)| -> AppResult<Vec<Cell>> {
            let frame = frame?;
            let mut row = Vec::with_capacity(header.len());
            row.push(Cell::Int(frame.frame_id.into()));
            row.push(Cell::Num(absolute_timestamp_sec(&frame, utc_wall_clock)));
            row.push(Cell::Num(frame.timestamp));
            // A missing height is unknown, not "on the ground".
            match &frame.ball {
                Some(ball) => row.extend([Cell::Num(ball.x), Cell::Num(ball.y), Cell::num(ball.z)]),
                None => row.extend([Cell::Empty, Cell::Empty, Cell::Empty]),
            }
            if is_native_provider {
                let motion = ball_motion.advance(&frame);
                row.extend(
                    [
                        motion.vx,
                        motion.vy,
                        motion.velocity,
                        motion.ax,
                        motion.ay,
                        motion.acceleration,
                    ]
                    .map(Cell::num),
                );
            }
            let frame_players = player_positions(&frame, provider_player_prefixes.as_ref());
            for prefix in &unique_players {
                let position = frame_players.get(prefix);
                row.push(Cell::num(position.map(|(x, _)| *x)));
                row.push(Cell::num(position.map(|(_, y)| *y)));
            }
            for attr in &unique_attributes {
                row.push(Cell::text(frame.attributes.get(attr).cloned()));
            }
            if let Some(events_by_frame) = provider_events_by_frame.as_ref() {
                let events = events_by_frame
                    .get(&frame.frame_id)
                    .map(Vec::as_slice)
                    .unwrap_or_default();
                let cells = provider_event_cells(events);
                row.push(Cell::text(cells.databallpy_event));
                row.push(cells.event_id.map_or(Cell::Empty, Cell::Int));
                row.push(Cell::num(cells.sync_certainty));
                row.push(Cell::text(cells.databallpro_event));
                row.push(Cell::text(cells.databallpro_event_ids));
            }
            let cells = resolve_annotations(frame_index);
            row.extend(
                [
                    cells.categories,
                    cells.subcategories,
                    cells.labels,
                    cells.notes,
                    cells.teams,
                ]
                .map(Cell::Text),
            );
            row.extend(cells.qualifiers.into_iter().map(Cell::Text));
            Ok(row)
        });

    if is_json_output(output_path) {
        // Streamed one row at a time rather than built as one `Value` tree.
        write_atomically(output_path, |writer| {
            writer.write_all(b"[")?;
            for (index, row) in rows.enumerate() {
                let object: serde_json::Map<String, Value> = header
                    .iter()
                    .cloned()
                    .zip(row?.into_iter().map(Cell::into_json))
                    .collect();
                if index > 0 {
                    writer.write_all(b",")?;
                }
                writer.write_all(b"\n  ")?;
                serde_json::to_writer(&mut *writer, &object)?;
            }
            writer.write_all(b"\n]\n")?;
            Ok(())
        })?;
    } else {
        write_atomically(output_path, |writer| {
            let mut csv = csv::Writer::from_writer(writer);
            csv.write_record(&header)?;
            for row in rows {
                csv.write_record(row?.into_iter().map(Cell::into_csv))?;
            }
            csv.flush()?;
            Ok(())
        })?;
    }

    Ok(FusedExportSummary {
        row_count: frame_count as u32,
        dropped_annotations: dropped_annotations as u32,
    })
}

/// One fused-export cell: written as text to CSV, typed in JSON. `Empty` is an
/// unknown value — an empty CSV cell, `null` in JSON.
enum Cell {
    Int(i64),
    Num(f64),
    Text(String),
    Empty,
}

impl Cell {
    fn num(value: Option<f64>) -> Self {
        value.map_or(Self::Empty, Self::Num)
    }

    fn text(value: Option<String>) -> Self {
        value.map_or(Self::Empty, Self::Text)
    }

    fn into_csv(self) -> String {
        match self {
            Self::Int(value) => value.to_string(),
            Self::Num(value) => value.to_string(),
            Self::Text(value) => value,
            Self::Empty => String::new(),
        }
    }

    fn into_json(self) -> Value {
        match self {
            Self::Int(value) => json!(value),
            Self::Num(value) => json!(value),
            Self::Text(value) => json!(value),
            Self::Empty => Value::Null,
        }
    }
}

/// This frame's player positions, keyed by export column prefix.
fn player_positions(
    frame: &crate::models::TrackingFrame,
    layout: Option<&crate::provider_export::PlayerColumnLayout>,
) -> HashMap<String, (f64, f64)> {
    frame
        .players
        .iter()
        .map(|player| {
            (
                player_prefix(layout, &player.team_id, &player.player_id),
                (player.x, player.y),
            )
        })
        .collect()
}

/// The qualifier columns of an export: `Qualifier_<group>` for each group the
/// project's qualifiers use, in order of group name, then `Qualifier` when any
/// qualifier has no group. A project without qualifiers has none.
struct QualifierColumns {
    groups: Vec<Option<String>>,
}

impl QualifierColumns {
    fn of(annotations: &[Annotation]) -> Self {
        let mut named = std::collections::BTreeSet::new();
        let mut ungrouped = false;
        for qualifier in annotations.iter().flat_map(|a| &a.qualifiers) {
            match &qualifier.group {
                Some(group) => {
                    named.insert(group.clone());
                }
                None => ungrouped = true,
            }
        }
        let mut groups: Vec<Option<String>> = named.into_iter().map(Some).collect();
        if ungrouped {
            groups.push(None);
        }
        Self { groups }
    }

    fn headers(&self) -> impl Iterator<Item = String> + '_ {
        self.groups.iter().map(|group| match group {
            Some(group) => format!("Qualifier_{group}"),
            None => "Qualifier".to_string(),
        })
    }

    /// One cell per column: a `" | "`-joined part per annotation, in the
    /// order of the other annotation columns, joined by `"; "`.
    fn cells(&self, annotations: &[&Annotation]) -> Vec<String> {
        self.groups
            .iter()
            .map(|group| {
                annotations
                    .iter()
                    .map(|annotation| {
                        annotation
                            .qualifiers
                            .iter()
                            .filter(|qualifier| &qualifier.group == group)
                            .map(|qualifier| qualifier.text.as_str())
                            .collect::<Vec<_>>()
                            .join(" | ")
                    })
                    .collect::<Vec<_>>()
                    .join("; ")
            })
            .collect()
    }
}

/// The `"; "`-joined annotation columns of one export row: the tag, notes and
/// team columns, then one per qualifier column.
struct AnnotationCells {
    categories: String,
    subcategories: String,
    labels: String,
    notes: String,
    /// `home`, `away`, or empty for an annotation without a team.
    teams: String,
    qualifiers: Vec<String>,
}

impl AnnotationCells {
    fn collect<'a>(
        annotations: impl Iterator<Item = &'a Annotation>,
        qualifier_columns: &QualifierColumns,
    ) -> Self {
        let annotations: Vec<&Annotation> = annotations.collect();
        let mut categories = Vec::new();
        let mut subcategories = Vec::new();
        let mut labels = Vec::new();
        let mut notes = Vec::new();
        let mut teams = Vec::new();
        for annotation in &annotations {
            categories.push(annotation.category.as_str());
            subcategories.push(annotation.subcategory.as_deref().unwrap_or_default());
            labels.push(annotation.label.as_str());
            notes.push(annotation.notes.as_deref().unwrap_or_default());
            teams.push(annotation.team.map(TeamSide::as_str).unwrap_or_default());
        }
        Self {
            categories: categories.join("; "),
            subcategories: subcategories.join("; "),
            labels: labels.join("; "),
            notes: notes.join("; "),
            teams: teams.join("; "),
            qualifiers: qualifier_columns.cells(&annotations),
        }
    }
}

/// Everything an export reads from the project database.
struct ExportInputs {
    project_dir: std::path::PathBuf,
    project_id: String,
    /// Absolute: the stored path is resolved against `project_dir`.
    video_path: String,
    sync_offset_ms: f64,
    drift_rate: f64,
    annotations: Vec<Annotation>,
}

impl ExportInputs {
    /// The project video's clock, from the frame index the player cached for
    /// it. A video that cannot be resolved any more falls back to linear, as
    /// the player would.
    fn clock(&self, video_fps: f64) -> VideoClock {
        let index = validate_path(&self.video_path).ok().and_then(|source| {
            crate::commands::frame_index::cached_frame_index(&self.project_dir, &source)
        });
        VideoClock::resolve(index, video_fps)
    }
}

/// Resolve the project the export belongs to and read everything the export
/// needs from SQLite, releasing the singleton lock before returning.
///
/// Holding the lock only this long keeps annotation edits from queueing behind
/// the DuckDB read and the file write. `with_conn_at` refuses to read a
/// different project's database than the one `project_dir` names.
fn read_export_inputs(sqlite: &SqliteDb, project_dir: &str) -> AppResult<ExportInputs> {
    let project_dir = validate_path(project_dir)?;
    let sqlite_path = project_dir.join("project.sqlite");
    if !sqlite_path.exists() {
        return Err(AppError::FileNotFound("Project database not found".into()));
    }
    sqlite.with_conn_at(&sqlite_path, |sqlite_conn| {
        let project_id = require_target_project_id(sqlite_conn, &project_dir)?;
        let (video_path, sync_offset_ms, drift_rate): (String, f64, f64) = sqlite_conn.query_row(
            "SELECT video_path, sync_offset_ms, COALESCE(drift_rate, 1.0)
             FROM projects WHERE id = ?1",
            [&project_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        // Left relative, the video would not be found, and `clock` would fall
        // back to linear without an error: a VFR export out of step.
        let video_path = from_project_relative(&project_dir, &video_path)
            .to_string_lossy()
            .into_owned();
        let annotations = load_project_annotations(sqlite_conn, &project_id)?;
        Ok(ExportInputs {
            project_dir: project_dir.clone(),
            project_id,
            video_path,
            sync_offset_ms,
            drift_rate,
            annotations,
        })
    })
}

/// Export fused data (tracking + annotations) to a CSV or JSON file.
#[tauri::command]
#[specta::specta]
pub async fn export_fused_data(
    app: tauri::AppHandle,
    project_dir: String,
    output_path: String,
    video_fps: f64,
) -> AppResult<FusedExportSummary> {
    // A fused export reads the whole match out of DuckDB and writes a row per
    // frame; on the async runtime that parks a worker for the several seconds
    // it takes. See `commands/blocking.rs`.
    crate::commands::blocking::run(app, move |app| {
        let project_db = app.state::<DuckDb>();
        let sqlite = app.state::<SqliteDb>();
        export_fused_data_blocking(&project_db, &sqlite, project_dir, output_path, video_fps)
    })
    .await
}

fn export_fused_data_blocking(
    project_db: &DuckDb,
    sqlite: &SqliteDb,
    project_dir: String,
    output_path: String,
    video_fps: f64,
) -> AppResult<FusedExportSummary> {
    log::info!("Starting fused data export to: {output_path}");
    let start_time = std::time::Instant::now();
    let output_path = validate_parent_path(&output_path)?;
    let inputs = read_export_inputs(sqlite, &project_dir)?;

    let summary = write_fused_export(
        project_db,
        &inputs.annotations,
        &output_path,
        &inputs.project_id,
        &ExportSyncParams {
            sync_offset_ms: inputs.sync_offset_ms,
            drift_rate: inputs.drift_rate,
            clock: inputs.clock(video_fps),
        },
    )?;

    let elapsed = start_time.elapsed().as_secs_f64();
    log::info!("Export completed in {elapsed:.2}s");
    Ok(summary)
}

/// Export the active native provider projection as CSV or JSON.
///
/// Tracking and event exports share the same conversion contract used for
/// automatic project-root CSV materialization after a raw provider import.
#[tauri::command]
#[specta::specta]
pub async fn export_provider_data(
    app: tauri::AppHandle,
    project_dir: String,
    output_path: String,
    kind: ProviderExportKind,
) -> AppResult<ProviderExportFile> {
    crate::commands::blocking::run(app, move |app| {
        let project_db = app.state::<DuckDb>();
        let sqlite = app.state::<SqliteDb>();
        export_provider_data_blocking(&project_db, &sqlite, project_dir, output_path, kind)
    })
    .await
}

fn export_provider_data_blocking(
    project_db: &DuckDb,
    sqlite: &SqliteDb,
    project_dir: String,
    output_path: String,
    kind: ProviderExportKind,
) -> AppResult<ProviderExportFile> {
    let project_dir = validate_path(&project_dir)?;
    let output_path = validate_parent_path(&output_path)?;
    let sqlite_path = project_dir.join("project.sqlite");
    if !sqlite_path.exists() {
        return Err(AppError::FileNotFound("Project database not found".into()));
    }
    // Only the project id comes from SQLite; release the lock before the
    // provider projection is streamed out of DuckDB.
    let project_id = sqlite.with_conn_at(&sqlite_path, |connection| {
        require_target_project_id(connection, &project_dir)
    })?;
    export_active_provider_data(project_db, &project_id, &output_path, kind)
}

/// Video-frame span `[start, end]` an annotation covers in the
/// annotations-only export, or `None` when it lies wholly before frame 0.
///
/// Negative frames clamp to 0. An end before its start is treated as a point at
/// the start, as the fused export reads it.
fn annotation_span(annotation: &Annotation) -> Option<(u32, u32)> {
    let start = annotation.start_frame;
    let end = annotation
        .end_frame
        .filter(|end| *end > start)
        .unwrap_or(start);
    if end < 0 {
        return None;
    }
    let clamp = |frame: i32| frame.max(0) as u32;
    Some((clamp(start), clamp(end)))
}

/// The Fused Data column of the same name holds the provider's raw value.
const BALL_STATUS_COLUMN: &str = "ball_status";

/// Whether the ball is in play at a given video time, from the tracking data.
pub struct BallStatusTimeline {
    /// In time order.
    samples: Vec<BallStatusSample>,
    has_periods: bool,
    sync_offset_ms: f64,
    drift_rate: f64,
}

impl BallStatusTimeline {
    /// `None` when the source never gives a ball status, as TGV does not.
    pub fn new(
        samples: Vec<BallStatusSample>,
        sync_offset_ms: f64,
        drift_rate: f64,
    ) -> Option<Self> {
        samples
            .iter()
            .any(|sample| sample.dead.is_some())
            .then(|| Self {
                has_periods: samples.iter().any(|sample| sample.period_id > 0),
                samples,
                sync_offset_ms,
                drift_rate: if drift_rate > 0.0 { drift_rate } else { 1.0 },
            })
    }

    /// Whether the ball is dead at `video_sec`, or `None` when the source does
    /// not say.
    ///
    /// There is no play outside the periods, so everything there is dead:
    /// before the first sample, after the last, between two periods, and in
    /// period 0. A provider can still flag the ball alive at half-time; TRACAB
    /// did for about 20 s in the matches checked.
    fn is_dead_at(&self, video_sec: f64) -> Option<bool> {
        // T_data = T_video * driftRate + syncOffset. Samples are whole ms.
        let data_ms = (video_sec * 1000.0 * self.drift_rate + self.sync_offset_ms).round() as i64;
        let after = self
            .samples
            .partition_point(|sample| sample.timestamp_ms <= data_ms);
        let Some(current) = after.checked_sub(1).map(|index| self.samples[index]) else {
            return Some(true);
        };
        let in_period = current.timestamp_ms == data_ms
            || self
                .samples
                .get(after)
                .is_some_and(|next| next.period_id == current.period_id);
        if !in_period || (self.has_periods && current.period_id <= 0) {
            Some(true)
        } else {
            current.dead
        }
    }
}

/// Write the annotations-only export: one row per video frame `0..total_frames`.
///
/// A range annotation is active on `[start, end)`, a point annotation on its
/// start frame. `Timestamp` is the frame's time on `clock`. With a
/// `ball_status` timeline, a last column says whether the ball is `alive` or
/// `dead`, for the Reliability tools to tell dead-ball blanks from the rest.
/// The file is written atomically, like the fused export.
pub fn write_annotations_only(
    annotations: &[Annotation],
    output_path: &Path,
    total_frames: u32,
    clock: &VideoClock,
    ball_status: Option<&BallStatusTimeline>,
) -> AppResult<()> {
    if !clock.is_usable() {
        return Err(AppError::Validation("FPS must be greater than zero".into()));
    }

    // Bucket annotations per frame once rather than scanning every
    // annotation for every frame.
    let mut by_frame: Vec<Vec<usize>> = vec![Vec::new(); total_frames as usize];
    for (annotation_index, annotation) in annotations.iter().enumerate() {
        let Some((start, end)) = annotation_span(annotation) else {
            continue;
        };
        let (from, until) = if start == end {
            (start, start.saturating_add(1))
        } else {
            (start, end)
        };
        for frame in from..until.min(total_frames) {
            by_frame[frame as usize].push(annotation_index);
        }
    }
    let qualifier_columns = QualifierColumns::of(annotations);
    let qualifier_headers: Vec<String> = qualifier_columns.headers().collect();
    let cells_at = |frame_id: u32| {
        AnnotationCells::collect(
            by_frame[frame_id as usize]
                .iter()
                .filter_map(|index| annotations.get(*index)),
            &qualifier_columns,
        )
    };
    let status_at = |timeline: &BallStatusTimeline, timestamp: f64| {
        timeline
            .is_dead_at(timestamp)
            .map(|dead| if dead { "dead" } else { "alive" })
    };

    if is_json_output(output_path) {
        // ── JSON Export ──
        write_atomically(output_path, |writer| {
            writer.write_all(b"[")?;
            for frame_id in 0..total_frames {
                let timestamp = clock.seconds_of_frame(f64::from(frame_id));
                let cells = cells_at(frame_id);
                if frame_id > 0 {
                    writer.write_all(b",")?;
                }
                let mut row = json!({
                    "Frame": frame_id,
                    "Timestamp": (timestamp * 10000.0).round() / 10000.0,
                    "Annotation_Category": cells.categories,
                    "Annotation_Subcategory": cells.subcategories,
                    "Annotation_Label": cells.labels,
                    "Annotation_Notes": cells.notes,
                    "Annotation_Team": cells.teams
                });
                if let Some(timeline) = ball_status {
                    row[BALL_STATUS_COLUMN] = json!(status_at(timeline, timestamp));
                }
                for (header, cell) in qualifier_headers.iter().zip(cells.qualifiers) {
                    row[header.as_str()] = json!(cell);
                }
                writer.write_all(b"\n  ")?;
                serde_json::to_writer(&mut *writer, &row)?;
            }
            writer.write_all(b"\n]\n")?;
            Ok(())
        })
    } else {
        // ── CSV Export ──
        write_atomically(output_path, |writer| {
            let mut wtr = csv::Writer::from_writer(writer);
            let mut header = vec![
                "Frame",
                "Timestamp",
                "Annotation_Category",
                "Annotation_Subcategory",
                "Annotation_Label",
                "Annotation_Notes",
                "Annotation_Team",
            ];
            header.extend(ball_status.map(|_| BALL_STATUS_COLUMN));
            header.extend(qualifier_headers.iter().map(String::as_str));
            wtr.write_record(header)?;

            for frame_id in 0..total_frames {
                let timestamp = clock.seconds_of_frame(f64::from(frame_id));
                let cells = cells_at(frame_id);
                let mut row = vec![
                    frame_id.to_string(),
                    format!("{timestamp:.4}"),
                    cells.categories,
                    cells.subcategories,
                    cells.labels,
                    cells.notes,
                    cells.teams,
                ];
                row.extend(ball_status.map(|timeline| {
                    status_at(timeline, timestamp)
                        .unwrap_or_default()
                        .to_string()
                }));
                row.extend(cells.qualifiers);
                wtr.write_record(row)?;
            }

            wtr.flush()?;
            Ok(())
        })
    }
}

/// Export only annotations as a frame-by-frame time series. Of the tracking
/// data it carries only the ball status, when there is one.
#[tauri::command]
#[specta::specta]
pub async fn export_annotations_only(
    app: tauri::AppHandle,
    project_dir: String,
    output_path: String,
    total_frames: u32,
    video_fps: f64,
) -> AppResult<()> {
    crate::commands::blocking::run(app, move |app| {
        export_annotations_only_blocking(
            &app.state::<DuckDb>(),
            &app.state::<SqliteDb>(),
            project_dir,
            output_path,
            total_frames,
            video_fps,
        )
    })
    .await
}

fn export_annotations_only_blocking(
    project_db: &DuckDb,
    sqlite: &SqliteDb,
    project_dir: String,
    output_path: String,
    total_frames: u32,
    video_fps: f64,
) -> AppResult<()> {
    log::info!("Starting annotation-only export to: {output_path}");
    let start_time = std::time::Instant::now();
    let output_path = validate_parent_path(&output_path)?;
    let inputs = read_export_inputs(sqlite, &project_dir)?;

    let ball_status = BallStatusTimeline::new(
        project_db.imported_ball_status(&inputs.project_id)?,
        inputs.sync_offset_ms,
        inputs.drift_rate,
    );

    write_annotations_only(
        &inputs.annotations,
        &output_path,
        total_frames,
        &inputs.clock(video_fps),
        ball_status.as_ref(),
    )?;

    let elapsed = start_time.elapsed().as_secs_f64();
    log::info!("Annotation export completed in {elapsed:.2}s");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{NewProviderDataset, ABSOLUTE_TIMESTAMP_ATTRIBUTE, SOURCE_ROTATED_ATTRIBUTE};
    use crate::models::{
        BallPosition, CanonicalEventType, CanonicalProviderEvent, PlayerPosition,
        ProviderBundleKind, ProviderCoordinateTransform, ProviderFrameSample,
        ProviderPlayerMetadata, ProviderPlayerSample, ProviderTeamMetadata, RawProviderEvent,
        TrackingFrame, PROVIDER_NORMALIZATION_VERSION,
    };
    use std::fs::File;
    use tempfile::tempdir;

    /// Helper: open a fresh, schema-initialized SqliteDb at `path`.
    /// Mirrors the DuckDb test fixture pattern; consolidates the
    /// per-test boilerplate after the singleton refactor.
    fn setup_sqlite(path: &Path) -> SqliteDb {
        let db = SqliteDb::new();
        db.connect(path).unwrap();
        db.init_schema().unwrap();
        db
    }

    #[test]
    fn export_inputs_come_from_the_row_the_marker_names() {
        // A database holding two project rows (written before `create_project`
        // refused to build on top of an existing project): the export must use
        // the directory's own row, as every other project command does.
        let temp = tempdir().unwrap();
        let dir = temp.path().canonicalize().unwrap();
        let db = setup_sqlite(&dir.join("project.sqlite"));
        let wanted = uuid::Uuid::new_v4().to_string();
        db.with_conn(|conn| {
            for (id, created_at, offset) in [("older", "2023-01-01", 1.0), (wanted.as_str(), "2024-01-01", 2.0)] {
                conn.execute(
                    "INSERT INTO projects (id, name, video_path, sync_offset_ms, created_at, updated_at)
                     VALUES (?1, ?1, '/v.mp4', ?2, ?3, ?3)",
                    rusqlite::params![id, offset, created_at],
                )?;
            }
            Ok(())
        })
        .unwrap();
        std::fs::write(dir.join(".research-project"), &wanted).unwrap();

        let inputs = read_export_inputs(&db, &dir.to_string_lossy()).unwrap();
        assert_eq!(inputs.project_id, wanted);
        assert_eq!(inputs.sync_offset_ms, 2.0);
    }

    /// Read the annotations through `conn`, then write the fused export — the
    /// command's two steps, run back to back.
    fn execute_export(
        duck: &DuckDb,
        conn: &Connection,
        output_path: &Path,
        project_id: &str,
        sync: &ExportSyncParams,
    ) -> AppResult<()> {
        let annotations = load_project_annotations(conn, project_id)?;
        write_fused_export(duck, &annotations, output_path, project_id, sync).map(|_| ())
    }

    /// Stage frames as an active CSV-import dataset, the way
    /// `stream_provider_tracking` does for the CanonicalCsv adapter.
    fn stage_csv_import(duck: &DuckDb, project_id: &str, frames: &[TrackingFrame]) {
        duck.begin_provider_dataset(NewProviderDataset {
            project_id,
            dataset_id: "csv-dataset",
            kind: ProviderBundleKind::CanonicalCsv,
            match_id: None,
            frame_rate: 0.0,
            archive_path: "sources.zip",
            manifest_json: "{}",
        })
        .unwrap();
        let epoch = frames
            .iter()
            .map(|frame| frame.timestamp)
            .fold(f64::INFINITY, f64::min);
        let epoch = if epoch.is_finite() { epoch } else { 0.0 };
        let samples = frames
            .iter()
            .map(|frame| {
                let timestamp_ms = ((frame.timestamp - epoch) * 1000.0).round() as i64;
                ProviderFrameSample {
                    frame_id: frame.frame_id as i64,
                    provider_frame_id: frame.frame_id.to_string(),
                    timestamp_ms,
                    absolute_timestamp_ms: None,
                    period_id: 0,
                    period_time_ms: timestamp_ms,
                    ball_status: None,
                    ball_possession: None,
                    is_gap_fill: false,
                    players: frame
                        .players
                        .iter()
                        .map(|player| ProviderPlayerSample {
                            player_id: player.player_id.clone(),
                            team_id: player.team_id.clone(),
                            jersey: None,
                            is_goalkeeper: false,
                            x: player.x,
                            y: player.y,
                        })
                        .collect(),
                    ball: frame.ball.clone(),
                }
            })
            .collect::<Vec<_>>();
        duck.append_provider_frames(project_id, "csv-dataset", &samples)
            .unwrap();
        duck.activate_provider_dataset(
            project_id,
            "csv-dataset",
            ProviderBundleKind::CanonicalCsv,
            Vec::new(),
            Vec::new(),
        )
        .unwrap();
    }

    pub(super) fn setup_native_fused_fixture(duck: &DuckDb, sqlite: &SqliteDb, project_id: &str) {
        setup_native_fused_fixture_of(duck, sqlite, project_id, ProviderBundleKind::OptaMatchTgv10);
    }

    fn setup_native_fused_fixture_of(
        duck: &DuckDb,
        sqlite: &SqliteDb,
        project_id: &str,
        kind: ProviderBundleKind,
    ) {
        sqlite
            .with_conn(|connection| {
                connection.execute(
                    "INSERT INTO projects (id, name, video_path) VALUES (?, ?, ?)",
                    [project_id, "Native Fused", "/tmp/vid.mp4"],
                )?;
                connection.execute(
                    "INSERT INTO annotations
                        (id, project_id, category, label, start_frame, end_frame,
                         coder_id, scheme_version)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    rusqlite::params![
                        "annotation-1",
                        project_id,
                        "Phase",
                        "Build-up",
                        0,
                        4,
                        "coder",
                        "v1"
                    ],
                )?;
                Ok(())
            })
            .unwrap();

        duck.begin_provider_dataset(NewProviderDataset {
            project_id,
            dataset_id: "native-dataset",
            kind,
            match_id: Some("match-1"),
            frame_rate: 10.0,
            archive_path: "archive.zip",
            manifest_json: "{}",
        })
        .unwrap();
        duck.insert_provider_metadata(
            project_id,
            "native-dataset",
            &[ProviderTeamMetadata {
                team_id: "team-home".to_string(),
                side: "Home".to_string(),
                name: Some("Home Team".to_string()),
            }],
            &[ProviderPlayerMetadata {
                player_id: "player-1".to_string(),
                team_id: "team-home".to_string(),
                side: "Home".to_string(),
                name: Some("Player One".to_string()),
                jersey: Some(9),
                is_goalkeeper: false,
            }],
        )
        .unwrap();
        duck.insert_provider_game_structure(
            project_id,
            "native-dataset",
            &[],
            &[],
            &[],
            &[ProviderCoordinateTransform {
                transform_id: "tracking-pitch".to_string(),
                domain: "tracking".to_string(),
                period_id: Some(1),
                source_system: "fixture".to_string(),
                source_units: "metres".to_string(),
                source_origin: "pitch_centre".to_string(),
                target_origin: "pitch_centre".to_string(),
                pitch_length_m: 105.0,
                pitch_width_m: 68.0,
                source_to_canonical_json: r#"{"x":{"scale":-1.0},"y":{"scale":-1.0}}"#.to_string(),
                canonical_to_source_json: "{}".to_string(),
                orientation_policy: "home_attacks_left_to_right".to_string(),
                normalization_version: PROVIDER_NORMALIZATION_VERSION.to_string(),
                provenance_json: "{}".to_string(),
            }],
        )
        .unwrap();
        duck.append_provider_frames(
            project_id,
            "native-dataset",
            &[
                ProviderFrameSample {
                    frame_id: 0,
                    provider_frame_id: "provider-frame-0".to_string(),
                    timestamp_ms: 0,
                    absolute_timestamp_ms: Some(1_700_000_000_000),
                    period_id: 1,
                    period_time_ms: 0,
                    ball_status: Some("alive".to_string()),
                    ball_possession: Some("team-home".to_string()),
                    is_gap_fill: false,
                    players: vec![ProviderPlayerSample {
                        player_id: "player-1".to_string(),
                        team_id: "team-home".to_string(),
                        jersey: Some(9),
                        is_goalkeeper: false,
                        x: 10.0,
                        y: 20.0,
                    }],
                    ball: Some(BallPosition {
                        x: 0.0,
                        y: 0.0,
                        z: Some(0.0),
                    }),
                },
                ProviderFrameSample {
                    frame_id: 1,
                    provider_frame_id: "provider-frame-1".to_string(),
                    timestamp_ms: 100,
                    absolute_timestamp_ms: Some(1_700_000_000_100),
                    period_id: 1,
                    period_time_ms: 100,
                    ball_status: Some("alive".to_string()),
                    ball_possession: Some("team-home".to_string()),
                    is_gap_fill: false,
                    players: vec![ProviderPlayerSample {
                        player_id: "player-1".to_string(),
                        team_id: "team-home".to_string(),
                        jersey: Some(9),
                        is_goalkeeper: false,
                        x: 10.5,
                        y: 20.0,
                    }],
                    ball: Some(BallPosition {
                        x: 1.0,
                        y: 0.0,
                        z: Some(0.0),
                    }),
                },
                ProviderFrameSample {
                    frame_id: 2,
                    provider_frame_id: "provider-frame-2".to_string(),
                    timestamp_ms: 200,
                    absolute_timestamp_ms: Some(1_700_000_000_200),
                    period_id: 1,
                    period_time_ms: 200,
                    ball_status: Some("alive".to_string()),
                    ball_possession: Some("team-home".to_string()),
                    is_gap_fill: false,
                    players: vec![ProviderPlayerSample {
                        player_id: "player-1".to_string(),
                        team_id: "team-home".to_string(),
                        jersey: Some(9),
                        is_goalkeeper: false,
                        x: 11.0,
                        y: 20.0,
                    }],
                    ball: Some(BallPosition {
                        x: 3.0,
                        y: 0.0,
                        z: Some(0.0),
                    }),
                },
            ],
        )
        .unwrap();
        duck.insert_provider_events(
            project_id,
            "native-dataset",
            &[
                RawProviderEvent {
                    source_event_id: "raw-carry".to_string(),
                    ordinal: 1,
                    period_id: 1,
                    period_time_ms: 100,
                    original_type: "Carry".to_string(),
                    team_id: Some("team-home".to_string()),
                    player_id: Some("player-1".to_string()),
                    raw_payload: "{}".to_string(),
                },
                RawProviderEvent {
                    source_event_id: "raw-pass".to_string(),
                    ordinal: 2,
                    period_id: 1,
                    period_time_ms: 100,
                    original_type: "Pass".to_string(),
                    team_id: Some("team-home".to_string()),
                    player_id: Some("player-1".to_string()),
                    raw_payload: "{}".to_string(),
                },
            ],
            &[
                CanonicalProviderEvent {
                    event_id: 1,
                    source_event_id: "raw-carry".to_string(),
                    event_type: CanonicalEventType::Carry,
                    subtype: None,
                    period_id: 1,
                    period_time_ms: 100,
                    team_id: Some("team-home".to_string()),
                    player_id: Some("player-1".to_string()),
                    opponent_id: None,
                    receiver_id: None,
                    start_x: Some(0.0),
                    start_y: Some(0.0),
                    end_x: Some(1.0),
                    end_y: Some(1.0),
                    outcome: Some(true),
                    facets_json: "{}".to_string(),
                    provenance_json: "{}".to_string(),
                    frame_id: Some(1),
                    sync_offset_ms: Some(0),
                    sync_method: Some("fixture_sync".to_string()),
                    sync_confidence: Some(0.8),
                },
                CanonicalProviderEvent {
                    event_id: 2,
                    source_event_id: "raw-pass".to_string(),
                    event_type: CanonicalEventType::Pass,
                    subtype: None,
                    period_id: 1,
                    period_time_ms: 100,
                    team_id: Some("team-home".to_string()),
                    player_id: Some("player-1".to_string()),
                    opponent_id: None,
                    receiver_id: None,
                    start_x: Some(0.0),
                    start_y: Some(0.0),
                    end_x: Some(1.0),
                    end_y: Some(1.0),
                    outcome: Some(true),
                    facets_json: "{}".to_string(),
                    provenance_json: "{}".to_string(),
                    frame_id: Some(1),
                    sync_offset_ms: Some(0),
                    sync_method: Some("fixture_sync".to_string()),
                    sync_confidence: Some(0.92),
                },
            ],
        )
        .unwrap();
        duck.activate_provider_dataset(
            project_id,
            "native-dataset",
            ProviderBundleKind::OptaMatchTgv10,
            Vec::new(),
            Vec::new(),
        )
        .unwrap();
    }

    /// The naming contract between the two export pipelines.
    ///
    /// They used to derive player column names separately: this module joined
    /// the roster and interpolated `COALESCE(side, team_id)` with no
    /// sanitisation, while `provider_export` sanitised, mapped `0`/`1` onto a
    /// side by substring, and de-duplicated. The same player was `Home_9` in
    /// the fused export and `tracking_home_9` in the provider export, so an
    /// analyst joining the two files on column name silently lost every row —
    /// a correctness bug that looked like a tidiness one.
    ///
    /// Both now read `provider_export::player_column_layout`. This asserts the
    /// property that matters rather than the implementation: run both exports
    /// over one dataset and require the player columns to be the same names.
    #[test]
    fn both_exports_name_players_identically() {
        let dir = tempdir().unwrap();
        let sqlite_path = dir.path().join("project.sqlite");
        let project_id = "naming-contract";
        let sqlite = setup_sqlite(&sqlite_path);
        let duck = DuckDb::new();
        duck.connect(":memory:").unwrap();
        duck.init_schema().unwrap();
        setup_native_fused_fixture(&duck, &sqlite, project_id);

        let fused_path = dir.path().join("fused.csv");
        let sync = ExportSyncParams {
            sync_offset_ms: 0.0,
            drift_rate: 1.0,
            clock: VideoClock::linear(25.0),
        };
        sqlite
            .with_conn(|connection| {
                execute_export(&duck, connection, &fused_path, project_id, &sync)
            })
            .unwrap();

        let provider_path = dir.path().join("provider.csv");
        crate::provider_export::export_active_provider_data(
            &duck,
            project_id,
            &provider_path,
            ProviderExportKind::Tracking,
        )
        .unwrap();

        /// Player column bases, with each file's own coordinate suffix removed.
        fn player_columns(path: &Path, suffix: &str) -> BTreeSet<String> {
            let mut reader = csv::Reader::from_path(path).unwrap();
            reader
                .headers()
                .unwrap()
                .iter()
                .filter_map(|header| header.strip_suffix(suffix))
                .filter(|base| !base.eq_ignore_ascii_case("ball"))
                .map(str::to_string)
                .collect()
        }

        let fused = player_columns(&fused_path, "_X");
        let provider = player_columns(&provider_path, "_x");

        assert!(
            !fused.is_empty(),
            "the fixture must produce at least one player column"
        );
        assert_eq!(
            fused, provider,
            "the two exports named the same players differently; a join on \
             column name between the two files would drop rows"
        );
    }

    #[test]
    fn native_fused_export_contains_synced_events_and_annotations() {
        let dir = tempdir().unwrap();
        let sqlite_path = dir.path().join("project.sqlite");
        let csv_path = dir.path().join("fused.csv");
        let json_path = dir.path().join("fused.json");
        let project_id = "native-fused";
        let sqlite = setup_sqlite(&sqlite_path);
        let duck = DuckDb::new();
        duck.connect(":memory:").unwrap();
        duck.init_schema().unwrap();
        setup_native_fused_fixture(&duck, &sqlite, project_id);

        let sync = ExportSyncParams {
            sync_offset_ms: 0.0,
            drift_rate: 1.0,
            clock: VideoClock::linear(25.0),
        };
        sqlite
            .with_conn(|connection| {
                execute_export(&duck, connection, &csv_path, project_id, &sync)?;
                execute_export(&duck, connection, &json_path, project_id, &sync)
            })
            .unwrap();

        let mut reader = csv::Reader::from_path(&csv_path).unwrap();
        let headers = reader.headers().unwrap().clone();
        let records = reader.records().collect::<Result<Vec<_>, _>>().unwrap();
        let event_record = &records[1];
        let value = |record: &csv::StringRecord, name: &str| {
            let index = headers.iter().position(|header| header == name).unwrap();
            record.get(index).unwrap().to_string()
        };
        // Column names come from the roster's side and the jersey, through
        // the one layout both exports share — `home_9`, not `Home_9` from the
        // fused path's own naming and not `tracking_home_9` from the provider
        // path's. See `provider_export::player_column_layout`.
        assert!(headers.iter().any(|header| header == "home_9_X"));
        assert!(!headers.iter().any(|header| header == "home_player_1_X"));
        assert_eq!(value(event_record, "ball_vx"), "10");
        assert_eq!(value(&records[2], "ball_ax"), "100");
        assert_eq!(value(event_record, "databallpy_event"), "pass");
        assert_eq!(value(event_record, "event_id"), "2");
        assert_eq!(value(event_record, "sync_certainty"), "0.92");
        assert_eq!(value(event_record, "databallpro_event"), "carry;pass");
        // The same ids as `event_id`, one per type in `databallpro_event`.
        assert_eq!(value(event_record, "databallpro_event_ids"), "1;2");
        assert_eq!(value(event_record, "Annotation_Category"), "Phase");
        assert_eq!(value(event_record, "Annotation_Label"), "Build-up");

        let json: Value = serde_json::from_reader(File::open(&json_path).unwrap()).unwrap();
        let row = &json.as_array().unwrap()[1];
        assert_eq!(row["home_9_X"], 10.5);
        assert!(row.get("home_player_1_X").is_none());
        assert_eq!(row["ball_vx"], 10.0);
        assert_eq!(json.as_array().unwrap()[2]["ball_ax"], 100.0);
        assert_eq!(row["databallpy_event"], "pass");
        assert_eq!(row["event_id"], 2);
        assert_eq!(row["sync_certainty"], 0.92);
        assert_eq!(row["databallpro_event"], "carry;pass");
        assert_eq!(row["databallpro_event_ids"], "1;2");
        assert_eq!(row["Annotation_Category"], "Phase");
        assert_eq!(row["Annotation_Label"], "Build-up");
    }

    #[test]
    fn test_export_fused_data() {
        // 1. Setup
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("project.sqlite");
        let csv_path = dir.path().join("output.csv");
        let project_id = "test_p1";

        let sqlite = setup_sqlite(&db_path);

        let duck = DuckDb::new();
        duck.connect(":memory:").unwrap();
        duck.init_schema().unwrap();

        // 2. Insert Data
        sqlite
            .with_conn(|conn| {
                conn.execute(
                    "INSERT INTO projects (id, name, video_path) VALUES (?, ?, ?)",
                    [project_id, "Test Project", "/tmp/vid.mp4"],
                )?;
                conn.execute(
                    "INSERT INTO annotations (id, project_id, category, label, start_frame, end_frame, coder_id, scheme_version)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    rusqlite::params!["a1", project_id, "Phase", "Attack", 0, 10, "me", "v1"],
                )?;
                Ok(())
            })
            .unwrap();

        // Tracking (Frame 5)
        let frame = TrackingFrame {
            frame_id: 5,
            timestamp: 0.2,
            players: vec![PlayerPosition {
                player_id: "p1".into(),
                team_id: "Home".into(),
                side: Some(crate::models::TeamSide::Home),
                x: 10.0,
                y: 20.0,
            }],
            ball: Some(BallPosition {
                x: 50.0,
                y: 50.0,
                z: None,
            }),

            attributes: HashMap::new(),
        };
        stage_csv_import(&duck, project_id, &[frame]);

        // 3. Execute
        sqlite
            .with_conn(|conn| {
                execute_export(
                    &duck,
                    conn,
                    &csv_path,
                    project_id,
                    &ExportSyncParams {
                        sync_offset_ms: 0.0,
                        drift_rate: 1.0,                 // no drift
                        clock: VideoClock::linear(25.0), // so frame 5 at 0.2s aligns: 0.2*25 = 5
                    },
                )
            })
            .expect("Export failed");

        // 4. Verify CSV Content
        let mut rdr = csv::Reader::from_path(&csv_path).unwrap();
        let headers = rdr.headers().unwrap().clone();

        assert!(headers.iter().any(|h| h == "home_p1_X"));
        assert!(headers.iter().any(|h| h == "Annotation_Label"));
        assert!(headers.iter().any(|h| h == "Annotation_Category"));

        // Check Row
        let mut records = rdr.records();
        let record = records.next().unwrap().unwrap();

        // Find Annotation column index
        let phase_idx = headers
            .iter()
            .position(|h| h == "Annotation_Category")
            .unwrap();
        let val = &record[phase_idx];
        assert_eq!(val, "Phase");

        let label_idx = headers
            .iter()
            .position(|h| h == "Annotation_Label")
            .unwrap();
        let val = &record[label_idx];
        assert_eq!(val, "Attack");

        // Find Player X index
        let px_idx = headers.iter().position(|h| h == "home_p1_X").unwrap();
        let val = &record[px_idx];
        assert_eq!(val, "10");

        let source_idx = headers.iter().position(|h| h == "source").unwrap();
        assert_eq!(&record[source_idx], "csv");

        // An unknown ball height is an empty cell, not a ground-level 0.
        let ball_z_idx = headers.iter().position(|h| h == "Ball_Z").unwrap();
        assert_eq!(&record[ball_z_idx], "");
    }

    #[test]
    fn fused_export_names_each_annotation_team_in_label_order() {
        let dir = tempdir().unwrap();
        let csv_path = dir.path().join("output.csv");
        let project_id = "test_p1";
        let sqlite = setup_sqlite(&dir.path().join("project.sqlite"));
        let duck = DuckDb::new();
        duck.connect(":memory:").unwrap();
        duck.init_schema().unwrap();
        sqlite
            .with_conn(|conn| {
                conn.execute(
                    "INSERT INTO projects (id, name, video_path) VALUES (?, ?, ?)",
                    [project_id, "Test Project", "/tmp/vid.mp4"],
                )?;
                // One of the home team, then one without a team.
                for (id, label, team) in [("a1", "Attack", Some("home")), ("a2", "Press", None)] {
                    conn.execute(
                        "INSERT INTO annotations (id, project_id, category, label, start_frame,
                             end_frame, coder_id, scheme_version, team)
                         VALUES (?, ?, 'Phase', ?, 0, 10, 'me', 'v1', ?)",
                        rusqlite::params![id, project_id, label, team],
                    )?;
                }
                Ok(())
            })
            .unwrap();
        // A dataset needs a player to be active.
        let frame = TrackingFrame {
            frame_id: 5,
            timestamp: 0.2,
            players: vec![PlayerPosition {
                player_id: "p1".into(),
                team_id: "Home".into(),
                side: Some(TeamSide::Home),
                x: 10.0,
                y: 20.0,
            }],
            ball: None,
            attributes: HashMap::new(),
        };
        stage_csv_import(&duck, project_id, &[frame]);
        sqlite
            .with_conn(|conn| {
                execute_export(
                    &duck,
                    conn,
                    &csv_path,
                    project_id,
                    &ExportSyncParams {
                        sync_offset_ms: 0.0,
                        drift_rate: 1.0,
                        clock: VideoClock::linear(25.0),
                    },
                )
            })
            .expect("Export failed");

        let mut reader = csv::Reader::from_path(&csv_path).unwrap();
        let headers = reader.headers().unwrap().clone();
        let column = |name: &str| headers.iter().position(|h| h == name).unwrap();
        assert_eq!(column("Annotation_Team"), column("Annotation_Notes") + 1);
        let record = reader.records().next().unwrap().unwrap();
        assert_eq!(&record[column("Annotation_Label")], "Attack; Press");
        assert_eq!(&record[column("Annotation_Team")], "home; ");
    }

    #[test]
    fn canonical_csv_fused_export_contains_databallpy_events_and_source_csv() {
        let dir = tempdir().unwrap();
        let sqlite_path = dir.path().join("project.sqlite");
        let csv_path = dir.path().join("fused.csv");
        let project_id = "csv-fused";
        let sqlite = setup_sqlite(&sqlite_path);
        let duck = DuckDb::new();
        duck.connect(":memory:").unwrap();
        duck.init_schema().unwrap();

        sqlite
            .with_conn(|connection| {
                connection.execute(
                    "INSERT INTO projects (id, name, video_path) VALUES (?, ?, ?)",
                    [project_id, "CSV Fused", "/tmp/vid.mp4"],
                )?;
                Ok(())
            })
            .unwrap();

        let frame = TrackingFrame {
            frame_id: 0,
            timestamp: 0.0,
            players: vec![PlayerPosition {
                player_id: "1".into(),
                team_id: "Home".into(),
                side: Some(crate::models::TeamSide::Home),
                x: 10.0,
                y: 20.0,
            }],
            ball: Some(BallPosition {
                x: 0.0,
                y: 0.0,
                z: None,
            }),
            attributes: HashMap::new(),
        };
        stage_csv_import(&duck, project_id, &[frame]);

        duck.insert_provider_events(
            project_id,
            "csv-dataset",
            &[RawProviderEvent {
                source_event_id: "101".to_string(),
                ordinal: 101,
                period_id: 1,
                period_time_ms: 0,
                original_type: "pass".to_string(),
                team_id: Some("Home".to_string()),
                player_id: None,
                raw_payload: "{}".to_string(),
            }],
            &[CanonicalProviderEvent {
                event_id: 101,
                source_event_id: "101".to_string(),
                event_type: CanonicalEventType::Pass,
                subtype: None,
                period_id: 1,
                period_time_ms: 0,
                team_id: Some("Home".to_string()),
                player_id: None,
                opponent_id: None,
                receiver_id: None,
                start_x: Some(0.0),
                start_y: Some(0.0),
                end_x: None,
                end_y: None,
                outcome: Some(true),
                facets_json: "{}".to_string(),
                provenance_json: "{}".to_string(),
                frame_id: Some(0),
                sync_offset_ms: Some(0),
                sync_method: Some("csv_direct".to_string()),
                sync_confidence: Some(0.98),
            }],
        )
        .unwrap();

        let sync = ExportSyncParams {
            sync_offset_ms: 0.0,
            drift_rate: 1.0,
            clock: VideoClock::linear(25.0),
        };
        sqlite
            .with_conn(|connection| execute_export(&duck, connection, &csv_path, project_id, &sync))
            .unwrap();

        let mut reader = csv::Reader::from_path(&csv_path).unwrap();
        let headers = reader.headers().unwrap().clone();
        let records = reader.records().collect::<Result<Vec<_>, _>>().unwrap();
        let record = &records[0];
        let val = |name: &str| {
            let index = headers.iter().position(|h| h == name).unwrap();
            record.get(index).unwrap().to_string()
        };

        assert_eq!(val("source"), "csv");
        assert_eq!(val("databallpy_event"), "pass");
        assert_eq!(val("event_id"), "101");
        assert_eq!(val("sync_certainty"), "0.98");
    }

    #[test]
    fn legacy_canonical_csv_event_without_raw_row_recovers_its_event_id() {
        let duck = DuckDb::new();
        duck.connect(":memory:").unwrap();
        duck.init_schema().unwrap();
        stage_csv_import(
            &duck,
            "legacy-csv",
            &[TrackingFrame {
                frame_id: 0,
                timestamp: 0.0,
                players: vec![PlayerPosition {
                    player_id: "1".into(),
                    team_id: "Home".into(),
                    side: Some(crate::models::TeamSide::Home),
                    x: 0.0,
                    y: 0.0,
                }],
                ball: None,
                attributes: HashMap::new(),
            }],
        );
        duck.insert_provider_events(
            "legacy-csv",
            "csv-dataset",
            &[],
            &[CanonicalProviderEvent {
                event_id: 7,
                source_event_id: "csv-7".to_string(),
                event_type: CanonicalEventType::Pass,
                subtype: None,
                period_id: 1,
                period_time_ms: 0,
                team_id: Some("Home".to_string()),
                player_id: None,
                opponent_id: None,
                receiver_id: None,
                start_x: None,
                start_y: None,
                end_x: None,
                end_y: None,
                outcome: Some(true),
                facets_json: "{}".to_string(),
                provenance_json: "{}".to_string(),
                frame_id: Some(0),
                sync_offset_ms: Some(0),
                sync_method: Some("csv_direct".to_string()),
                sync_confidence: Some(1.0),
            }],
        )
        .unwrap();

        let events = active_provider_events_by_frame(&duck, "legacy-csv")
            .unwrap()
            .unwrap();
        let cells = provider_event_cells(events.get(&0).unwrap());
        assert_eq!(cells.databallpy_event.as_deref(), Some("pass"));
        assert_eq!(cells.event_id, Some(7));
        assert_eq!(cells.sync_certainty, Some(1.0));
    }

    #[test]
    fn test_export_fused_data_json() {
        // 1. Setup
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("project.sqlite");
        let json_path = dir.path().join("output.json");
        let project_id = "test_p1";

        let sqlite = setup_sqlite(&db_path);

        let duck = DuckDb::new();
        duck.connect(":memory:").unwrap();
        duck.init_schema().unwrap();

        // 2. Insert Data
        sqlite
            .with_conn(|conn| {
                conn.execute(
                    "INSERT INTO projects (id, name, video_path) VALUES (?, ?, ?)",
                    [project_id, "Test Project", "/tmp/vid.mp4"],
                )?;
                conn.execute(
                    "INSERT INTO annotations (id, project_id, category, label, start_frame, end_frame, coder_id, scheme_version)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    rusqlite::params!["a1", project_id, "Phase", "Attack", 0, 10, "me", "v1"],
                )?;
                Ok(())
            })
            .unwrap();

        let frame = TrackingFrame {
            frame_id: 5,
            timestamp: 0.2,
            players: vec![PlayerPosition {
                player_id: "p1".into(),
                team_id: "Home".into(),
                side: Some(crate::models::TeamSide::Home),
                x: 10.0,
                y: 20.0,
            }],
            ball: Some(BallPosition {
                x: 50.0,
                y: 50.0,
                z: None,
            }),

            attributes: HashMap::new(),
        };
        stage_csv_import(&duck, project_id, &[frame]);

        // 3. Execute
        sqlite
            .with_conn(|conn| {
                execute_export(
                    &duck,
                    conn,
                    &json_path,
                    project_id,
                    &ExportSyncParams {
                        sync_offset_ms: 0.0,
                        drift_rate: 1.0,
                        clock: VideoClock::linear(25.0),
                    },
                )
            })
            .expect("Export failed");

        // 4. Verify JSON Content
        let file = File::open(&json_path).unwrap();
        let json: Value = serde_json::from_reader(file).unwrap();

        assert!(json.is_array());
        let rows = json.as_array().unwrap();
        assert_eq!(rows.len(), 1);

        let row = &rows[0];
        assert_eq!(row["Frame"], 5);
        assert_eq!(row["home_p1_X"], 10.0);
        assert_eq!(row["Annotation_Label"], "Attack");
        assert_eq!(row["Annotation_Category"], "Phase");
    }

    /// First data row of a native fused export for a dataset of `kind`:
    /// `(Timestamp_Absolute, Timestamp)`, from the CSV and from the JSON.
    fn fused_first_row_times(kind: ProviderBundleKind) -> [(f64, f64); 2] {
        let dir = tempdir().unwrap();
        let csv_path = dir.path().join("fused.csv");
        let json_path = dir.path().join("fused.json");
        let project_id = "native-absolute-time";
        let sqlite = setup_sqlite(&dir.path().join("project.sqlite"));
        let duck = DuckDb::new();
        duck.connect(":memory:").unwrap();
        duck.init_schema().unwrap();
        setup_native_fused_fixture_of(&duck, &sqlite, project_id, kind);

        // `projects.tracking_epoch` is only ever written by the pre-pipeline
        // importer, so a provider-imported project always passes 0.0 here.
        let sync = ExportSyncParams {
            sync_offset_ms: 0.0,
            drift_rate: 1.0,
            clock: VideoClock::linear(25.0),
        };
        sqlite
            .with_conn(|connection| {
                execute_export(&duck, connection, &csv_path, project_id, &sync)?;
                execute_export(&duck, connection, &json_path, project_id, &sync)
            })
            .unwrap();

        let mut reader = csv::Reader::from_path(&csv_path).unwrap();
        let headers = reader.headers().unwrap().clone();
        let column = |name: &str| headers.iter().position(|header| header == name).unwrap();
        assert!(
            !headers
                .iter()
                .any(|header| header == ABSOLUTE_TIMESTAMP_ATTRIBUTE),
            "the absolute-time attribute must not leak into an extra column"
        );
        let frames = duck.get_all_imported_tracking_frames(project_id).unwrap();
        assert!(frames[0].attributes.contains_key(SOURCE_ROTATED_ATTRIBUTE));
        assert!(
            !headers
                .iter()
                .any(|header| header == SOURCE_ROTATED_ATTRIBUTE),
            "the rotation of a period must not leak into an extra column"
        );
        let record = reader.records().next().unwrap().unwrap();
        let rows: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(&json_path).unwrap()).unwrap();
        assert!(rows[0].get(ABSOLUTE_TIMESTAMP_ATTRIBUTE).is_none());
        [
            (
                record[column("Timestamp_Absolute")].parse().unwrap(),
                record[column("Timestamp")].parse().unwrap(),
            ),
            (
                rows[0]["Timestamp_Absolute"].as_f64().unwrap(),
                rows[0]["Timestamp"].as_f64().unwrap(),
            ),
        ]
    }

    #[test]
    fn native_fused_export_uses_the_providers_own_absolute_timestamps() {
        // The fixture's first frame carries 1_700_000_000_000 ms. Before this
        // was read from the frame metadata the column collapsed to the relative
        // timestamp, because the epoch was 0.
        for (absolute, relative) in fused_first_row_times(ProviderBundleKind::OptaF24Tracab25) {
            assert!(relative.abs() < 1e-6);
            assert!(
                (absolute - 1_700_000_000.0).abs() < 1e-3,
                "expected the provider wall-clock time, got {absolute}"
            );
        }
    }

    #[test]
    fn a_provider_with_only_a_local_clock_exports_no_unix_time() {
        // Match XML + TGV stamps frames with the local kick-off time. Written
        // as Unix seconds it would read as an instant several hours off, so
        // the column repeats the relative time, as it does for any source
        // without a wall clock.
        for (absolute, relative) in fused_first_row_times(ProviderBundleKind::OptaMatchTgv10) {
            assert!(relative.abs() < 1e-6);
            assert!((absolute - relative).abs() < 1e-6, "got {absolute}");
        }
    }

    #[test]
    fn a_ball_jump_leaves_fused_speed_and_acceleration_empty() {
        let frame = |frame_id: i32, x: f64| TrackingFrame {
            frame_id,
            timestamp: f64::from(frame_id) * 0.1,
            players: Vec::new(),
            ball: Some(BallPosition { x, y: 0.0, z: None }),
            attributes: HashMap::new(),
        };
        let mut tracker = BallMotionTracker::default();
        // 10 m/s, 10 m/s, then a ten-metre step (100 m/s), then 10 m/s again.
        let cells: Vec<BallMotionCells> = [0.0, 1.0, 2.0, 12.0, 13.0]
            .into_iter()
            .enumerate()
            .map(|(index, x)| tracker.advance(&frame(index as i32, x)))
            .collect();
        assert!((cells[2].velocity.unwrap() - 10.0).abs() < 1e-9);
        assert!(cells[2].acceleration.unwrap().abs() < 1e-9);
        assert!(cells[3].velocity.is_none() && cells[3].vx.is_none());
        assert!(cells[3].acceleration.is_none());
        assert!((cells[4].velocity.unwrap() - 10.0).abs() < 1e-9);
        assert!(cells[4].acceleration.is_none());
    }

    #[test]
    fn export_falls_back_to_relative_time_without_an_absolute_clock() {
        // A CSV import whose source held relative seconds records no absolute
        // timestamp, so both time columns must agree instead of drifting.
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("project.sqlite");
        let csv_path = dir.path().join("output.csv");
        let project_id = "test_relative_time";

        let sqlite = setup_sqlite(&db_path);

        let duck = DuckDb::new();
        duck.connect(":memory:").unwrap();
        duck.init_schema().unwrap();

        sqlite
            .with_conn(|conn| {
                conn.execute(
                    "INSERT INTO projects (id, name, video_path) VALUES (?, ?, ?)",
                    [project_id, "Zero Epoch", "/tmp/vid.mp4"],
                )?;
                Ok(())
            })
            .unwrap();

        let frame = TrackingFrame {
            frame_id: 5,
            timestamp: 0.2,
            players: vec![PlayerPosition {
                player_id: "p1".into(),
                team_id: "Home".into(),
                side: Some(crate::models::TeamSide::Home),
                x: 1.0,
                y: 2.0,
            }],
            ball: None,
            attributes: HashMap::new(),
        };
        stage_csv_import(&duck, project_id, &[frame]);

        sqlite
            .with_conn(|conn| {
                execute_export(
                    &duck,
                    conn,
                    &csv_path,
                    project_id,
                    &ExportSyncParams {
                        sync_offset_ms: 0.0,
                        drift_rate: 1.0,
                        clock: VideoClock::linear(25.0),
                    },
                )
            })
            .expect("Export failed");

        let mut rdr = csv::Reader::from_path(&csv_path).unwrap();
        let headers = rdr.headers().unwrap().clone();
        let relative_index = headers.iter().position(|h| h == "Timestamp").unwrap();
        let absolute_index = headers
            .iter()
            .position(|h| h == "Timestamp_Absolute")
            .unwrap();
        let record = rdr.records().next().unwrap().unwrap();
        let relative: f64 = record[relative_index].parse().unwrap();
        let absolute: f64 = record[absolute_index].parse().unwrap();

        // A single frame normalizes to 0.0, and without a wall clock the
        // absolute column can only repeat it.
        assert!(relative.abs() < 0.001, "expected ~0, got {relative}");
        assert!((absolute - relative).abs() < 0.001);
    }

    // ── Annotation → tracking-row mapping ───────────────────────────────
    //
    // The regression: the old mapping rounded each tracking row forward onto a
    // video frame and matched point annotations by equality, so every video
    // frame number the rounding could not produce silently swallowed its
    // annotations. `annotations_by_frame_index` inverts the containment, which
    // makes the loss impossible at any cadence ratio.

    fn point_annotation(id: &str, frame: i32) -> Annotation {
        Annotation {
            id: id.to_string(),
            project_id: "p".into(),
            category: "Phase".into(),
            subcategory: None,
            label: format!("point-{frame}"),
            start_frame: frame,
            end_frame: Some(frame),
            coder_id: "me".into(),
            scheme_version: "v1".into(),
            notes: None,
            qualifiers: Vec::new(),
            team: None,
            clip_path: None,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    fn range_annotation(id: &str, start: i32, end: i32) -> Annotation {
        Annotation {
            end_frame: Some(end),
            ..point_annotation(id, start)
        }
    }

    /// Tracking timestamps for `count` samples at `hz`, starting at zero.
    fn timestamps(hz: f64, count: usize) -> Vec<f64> {
        (0..count).map(|k| k as f64 / hz).collect()
    }

    /// Every annotation must land on exactly one row.
    fn assert_each_point_lands_once(tracking_hz: f64, video_fps: f64, video_frames: i32) {
        // Cover the whole tracking extent so no annotation is legitimately
        // outside it.
        let seconds = 4.0;
        let frames = timestamps(tracking_hz, (tracking_hz * seconds) as usize);
        let annotations: Vec<Annotation> = (0..video_frames)
            .map(|f| point_annotation(&format!("a{f}"), f))
            .collect();

        let by_frame = annotations_by_frame_index(
            &frames,
            &annotations,
            0.0,
            1.0,
            &VideoClock::linear(video_fps),
        );

        let mut placements = vec![0usize; annotations.len()];
        for slots in &by_frame {
            for index in slots {
                placements[*index] += 1;
            }
        }
        let lost: Vec<usize> = placements
            .iter()
            .enumerate()
            .filter(|(_, count)| **count == 0)
            .map(|(index, _)| index)
            .collect();
        assert!(
            lost.is_empty(),
            "{tracking_hz} Hz tracking / {video_fps} fps video lost {} of {} point annotations \
             (video frames {lost:?})",
            lost.len(),
            annotations.len()
        );
        assert!(
            placements.iter().all(|count| *count == 1),
            "each point annotation must land on exactly one row, got {placements:?}"
        );
    }

    #[test]
    fn point_annotations_survive_a_faster_video_at_30fps() {
        // The app's own live capture records at 30 fps; provider tracking is
        // 25 Hz. The old mapping lost one video frame in six here.
        assert_each_point_lands_once(25.0, 30.0, 90);
    }

    #[test]
    fn point_annotations_survive_a_much_sparser_tracking_cadence() {
        // The CSV parser advertises 10 Hz support; against 25 fps video the old
        // mapping could not reach 60% of the video frames.
        assert_each_point_lands_once(10.0, 25.0, 75);
    }

    #[test]
    fn point_annotations_survive_50fps_and_5994fps_video() {
        assert_each_point_lands_once(25.0, 50.0, 150);
        assert_each_point_lands_once(25.0, 59.94, 170);
    }

    #[test]
    fn point_annotations_survive_a_sync_offset_and_drift() {
        let frames = timestamps(25.0, 100);
        let annotations: Vec<Annotation> = (0..90)
            .map(|f| point_annotation(&format!("a{f}"), f))
            .collect();
        // Offset the data clock by 0.37 s and stretch it slightly.
        let by_frame = annotations_by_frame_index(
            &frames,
            &annotations,
            0.37,
            1.001,
            &VideoClock::linear(30.0),
        );

        let placed: usize = by_frame.iter().map(Vec::len).sum();
        assert_eq!(
            placed, 90,
            "offset and drift must shift which row an annotation lands on, not whether it lands"
        );
    }

    #[test]
    fn a_point_annotation_lands_on_the_row_whose_span_contains_it() {
        // 25 Hz rows at 0.00, 0.04, 0.08 …; video frame 3 at 30 fps is 0.1 s,
        // which sits inside row 2's span [0.08, 0.12).
        let frames = timestamps(25.0, 10);
        let by_frame = annotations_by_frame_index(
            &frames,
            &[point_annotation("a", 3)],
            0.0,
            1.0,
            &VideoClock::linear(30.0),
        );
        assert_eq!(by_frame[2], vec![0]);
        assert!(by_frame
            .iter()
            .enumerate()
            .all(|(i, s)| i == 2 || s.is_empty()));
    }

    #[test]
    fn two_annotations_in_the_same_row_both_appear() {
        // At 50 fps, video frames 4 and 5 (0.08 s and 0.10 s) both fall in the
        // 25 Hz row spanning [0.08, 0.12). One row, both labels.
        let frames = timestamps(25.0, 10);
        let annotations = vec![point_annotation("a", 4), point_annotation("b", 5)];
        let by_frame =
            annotations_by_frame_index(&frames, &annotations, 0.0, 1.0, &VideoClock::linear(50.0));
        assert_eq!(by_frame[2], vec![0, 1]);
    }

    #[test]
    fn a_range_annotation_covers_the_rows_inside_it() {
        // Rows at 25 Hz; the range covers video frames [25, 50) at 25 fps,
        // i.e. 1.0 s up to (not including) 2.0 s.
        let frames = timestamps(25.0, 100);
        let by_frame = annotations_by_frame_index(
            &frames,
            &[range_annotation("r", 25, 50)],
            0.0,
            1.0,
            &VideoClock::linear(25.0),
        );
        let covered: Vec<usize> = by_frame
            .iter()
            .enumerate()
            .filter(|(_, slots)| !slots.is_empty())
            .map(|(index, _)| index)
            .collect();
        assert_eq!(covered.first(), Some(&25));
        assert_eq!(covered.last(), Some(&49));
        assert_eq!(covered.len(), 25);
    }

    #[test]
    fn annotations_outside_the_tracking_extent_are_dropped() {
        let frames = timestamps(25.0, 10); // 0.00 .. 0.36 s
        let annotations = vec![
            point_annotation("before", -30), // negative video time
            point_annotation("after", 600),  // 24 s in, far past the extent
        ];
        let by_frame =
            annotations_by_frame_index(&frames, &annotations, 0.0, 1.0, &VideoClock::linear(25.0));
        assert!(
            by_frame.iter().all(Vec::is_empty),
            "out-of-extent annotations must not be forced onto the nearest row"
        );
    }

    #[test]
    fn a_point_annotation_on_the_final_row_still_lands() {
        let frames = timestamps(25.0, 10); // last row at 0.36 s
                                           // Video frame 9 at 25 fps is exactly 0.36 s.
        let by_frame = annotations_by_frame_index(
            &frames,
            &[point_annotation("last", 9)],
            0.0,
            1.0,
            &VideoClock::linear(25.0),
        );
        assert_eq!(by_frame[9], vec![0]);
    }

    #[test]
    fn mapping_tolerates_unsorted_and_degenerate_input() {
        // Rows out of time order must still map correctly.
        let frames = vec![0.08, 0.00, 0.04];
        let by_frame = annotations_by_frame_index(
            &frames,
            &[point_annotation("a", 1)],
            0.0,
            1.0,
            &VideoClock::linear(25.0),
        );
        assert_eq!(by_frame[2], vec![0], "0.04 s row is at index 2");

        // Degenerate inputs must not panic.
        assert!(annotations_by_frame_index(
            &[],
            &[point_annotation("a", 1)],
            0.0,
            1.0,
            &VideoClock::linear(25.0)
        )
        .is_empty());
        assert_eq!(
            annotations_by_frame_index(
                &[0.0],
                &[point_annotation("a", 1)],
                0.0,
                1.0,
                &VideoClock::linear(0.0)
            ),
            vec![Vec::<usize>::new()],
            "a non-positive fps must not divide by zero"
        );
    }

    // ── Annotations-only export ──

    fn annotations_only_rows(annotations: &[Annotation], total_frames: u32) -> Vec<(u32, String)> {
        let dir = tempdir().unwrap();
        let output = dir.path().join("annotations.csv");
        write_annotations_only(
            annotations,
            &output,
            total_frames,
            &VideoClock::linear(25.0),
            None,
        )
        .unwrap();
        let mut reader = csv::Reader::from_path(&output).unwrap();
        reader
            .records()
            .map(|record| {
                let record = record.unwrap();
                (record[0].parse().unwrap(), record[4].to_string())
            })
            .collect()
    }

    #[test]
    fn annotations_only_writes_one_row_per_video_frame() {
        let rows = annotations_only_rows(&[], 5);
        assert_eq!(
            rows.iter().map(|(frame, _)| *frame).collect::<Vec<_>>(),
            vec![0, 1, 2, 3, 4],
            "total_frames rows, none past the end of the video"
        );
    }

    #[test]
    fn annotations_only_places_ranges_and_points() {
        let rows =
            annotations_only_rows(&[range_annotation("r", 1, 3), point_annotation("p", 4)], 6);
        let labels: Vec<&str> = rows.iter().map(|(_, label)| label.as_str()).collect();
        assert_eq!(labels, vec!["", "point-1", "point-1", "", "point-4", ""]);
    }

    #[test]
    fn annotations_only_keeps_inverted_and_negative_annotations() {
        let inverted = range_annotation("inverted", 3, 1);
        let straddling = range_annotation("straddling", -2, 2);
        let rows = annotations_only_rows(&[inverted, straddling], 5);
        let labels: Vec<&str> = rows.iter().map(|(_, label)| label.as_str()).collect();
        assert_eq!(
            labels,
            vec!["point--2", "point--2", "", "point-3", ""],
            "an end before its start is a point; a negative start clamps to frame 0"
        );
        assert_eq!(annotation_span(&point_annotation("gone", -4)), None);
    }

    fn qualified(
        id: &str,
        start: i32,
        end: i32,
        qualifiers: &[(Option<&str>, &str)],
    ) -> Annotation {
        Annotation {
            qualifiers: qualifiers
                .iter()
                .map(|(group, text)| crate::models::Qualifier {
                    group: group.map(str::to_string),
                    text: text.to_string(),
                })
                .collect(),
            ..range_annotation(id, start, end)
        }
    }

    #[test]
    fn qualifier_columns_follow_every_other_column_and_align_by_annotation() {
        let first = qualified(
            "a",
            0,
            3,
            &[
                (Some("Outcome"), "Won"),
                (Some("Player"), "10"),
                (Some("Player"), "7"),
            ],
        );
        let second = qualified(
            "b",
            1,
            2,
            &[(Some("BLOCK - LOCATION"), "Mid"), (None, "Review")],
        );
        let dir = tempdir().unwrap();
        let output = dir.path().join("annotations.csv");
        write_annotations_only(
            &[first, second],
            &output,
            3,
            &VideoClock::linear(25.0),
            None,
        )
        .unwrap();
        let mut reader = csv::Reader::from_path(&output).unwrap();
        let header: Vec<String> = reader
            .headers()
            .unwrap()
            .iter()
            .map(str::to_string)
            .collect();
        assert_eq!(
            header[7..],
            [
                "Qualifier_BLOCK - LOCATION",
                "Qualifier_Outcome",
                "Qualifier_Player",
                "Qualifier"
            ]
        );
        let rows: Vec<Vec<String>> = reader
            .records()
            .map(|record| record.unwrap().iter().map(str::to_string).collect())
            .collect();
        // Frame 0: only the first annotation; frame 1: both, in label order.
        assert_eq!(rows[0][7..], ["", "Won", "10 | 7", ""]);
        assert_eq!(rows[1][2], "Phase; Phase");
        assert_eq!(rows[1][7..], ["; Mid", "Won; ", "10 | 7; ", "; Review"]);
    }

    #[test]
    fn an_export_without_qualifiers_has_no_qualifier_columns() {
        let dir = tempdir().unwrap();
        let output = dir.path().join("annotations.csv");
        write_annotations_only(
            &[range_annotation("r", 0, 2)],
            &output,
            2,
            &VideoClock::linear(25.0),
            None,
        )
        .unwrap();
        let mut reader = csv::Reader::from_path(&output).unwrap();
        let header: Vec<&str> = reader.headers().unwrap().iter().collect::<Vec<_>>();
        assert_eq!(
            header,
            [
                "Frame",
                "Timestamp",
                "Annotation_Category",
                "Annotation_Subcategory",
                "Annotation_Label",
                "Annotation_Notes",
                "Annotation_Team"
            ]
        );
    }

    #[test]
    fn annotations_only_names_the_team_of_each_annotation() {
        let dir = tempdir().unwrap();
        let away = Annotation {
            team: Some(TeamSide::Away),
            ..range_annotation("r", 0, 2)
        };
        let csv_path = dir.path().join("annotations.csv");
        write_annotations_only(
            std::slice::from_ref(&away),
            &csv_path,
            2,
            &VideoClock::linear(25.0),
            None,
        )
        .unwrap();
        let mut reader = csv::Reader::from_path(&csv_path).unwrap();
        assert_eq!(&reader.headers().unwrap()[6], "Annotation_Team");
        let record = reader.records().next().unwrap().unwrap();
        assert_eq!(&record[6], "away");

        let json_path = dir.path().join("annotations.json");
        write_annotations_only(&[away], &json_path, 2, &VideoClock::linear(25.0), None).unwrap();
        let rows: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(&json_path).unwrap()).unwrap();
        assert_eq!(rows[0]["Annotation_Team"], "away");
    }

    #[test]
    fn annotations_only_json_carries_qualifier_keys() {
        let dir = tempdir().unwrap();
        let output = dir.path().join("annotations.json");
        write_annotations_only(
            &[qualified("q", 0, 2, &[(Some("Outcome"), "Lost")])],
            &output,
            2,
            &VideoClock::linear(25.0),
            None,
        )
        .unwrap();
        let rows: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(&output).unwrap()).unwrap();
        assert_eq!(rows[0]["Qualifier_Outcome"], "Lost");
    }

    #[test]
    fn annotations_only_json_is_one_valid_array() {
        let dir = tempdir().unwrap();
        let output = dir.path().join("annotations.json");
        write_annotations_only(
            &[point_annotation("p", 1)],
            &output,
            3,
            &VideoClock::linear(25.0),
            None,
        )
        .unwrap();
        let rows: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(&output).unwrap()).unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[1]["Annotation_Label"], "point-1");
        assert_eq!(rows[1]["Timestamp"], 0.04);
    }

    /// Samples every 100 ms: `(period, dead)`.
    fn ball_samples(values: &[(i32, Option<bool>)]) -> Vec<BallStatusSample> {
        (0_i64..)
            .zip(values)
            .map(|(index, (period_id, dead))| BallStatusSample {
                timestamp_ms: index * 100,
                period_id: *period_id,
                dead: *dead,
            })
            .collect()
    }

    const ALIVE: Option<bool> = Some(false);
    const DEAD: Option<bool> = Some(true);

    #[test]
    fn ball_status_holds_until_the_next_sample() {
        let samples = ball_samples(&[(1, ALIVE), (1, DEAD), (1, None), (1, ALIVE)]);
        let timeline = BallStatusTimeline::new(samples, 0.0, 1.0).unwrap();
        let at = |sec: f64| timeline.is_dead_at(sec);
        assert_eq!((at(0.0), at(0.09)), (ALIVE, ALIVE));
        assert_eq!((at(0.1), at(0.19)), (DEAD, DEAD));
        assert_eq!(at(0.2), None, "a frame with no status stays unknown");
        assert_eq!(at(0.3), ALIVE, "the last sample itself is still in play");
    }

    #[test]
    fn there_is_no_play_outside_the_periods() {
        // Half-time is recorded as period 0, where the provider says alive.
        let samples = ball_samples(&[(1, ALIVE), (1, ALIVE), (0, ALIVE), (0, None), (2, ALIVE)]);
        let recorded = BallStatusTimeline::new(samples, 1000.0, 1.0).unwrap();
        let at = |data_sec: f64| recorded.is_dead_at(data_sec - 1.0);
        assert_eq!((at(-0.1), at(0.5)), (DEAD, DEAD), "before and after");
        assert_eq!((at(0.2), at(0.3)), (DEAD, DEAD), "period 0");
        assert_eq!((at(0.0), at(0.1), at(0.4)), (ALIVE, ALIVE, ALIVE));

        // Half-time is missing from the data, so nothing covers it.
        let mut samples = ball_samples(&[(1, ALIVE), (1, ALIVE), (2, ALIVE), (2, ALIVE)]);
        for sample in &mut samples[2..] {
            sample.timestamp_ms += 900_000;
        }
        let missing = BallStatusTimeline::new(samples, 0.0, 1.0).unwrap();
        assert_eq!(missing.is_dead_at(450.0), DEAD);
        assert_eq!(missing.is_dead_at(900.25), ALIVE);
    }

    #[test]
    fn a_source_without_periods_goes_by_its_status_alone() {
        // Every frame of a CSV import can carry period 0.
        let samples = ball_samples(&[(0, ALIVE), (0, DEAD), (0, ALIVE)]);
        let timeline = BallStatusTimeline::new(samples, 0.0, 1.0).unwrap();
        assert_eq!(timeline.is_dead_at(0.0), ALIVE);
        assert_eq!(timeline.is_dead_at(0.1), DEAD);

        let silent = ball_samples(&[(1, None), (0, None)]);
        assert!(BallStatusTimeline::new(silent, 0.0, 1.0).is_none());
        assert!(BallStatusTimeline::new(Vec::new(), 0.0, 1.0).is_none());
    }

    #[test]
    fn annotations_only_appends_the_ball_status_on_the_video_clock() {
        let dir = tempdir().unwrap();
        // Frame f at 10 fps is at f * 200 ms + 100 ms on the data clock.
        let samples = ball_samples(&[
            (1, ALIVE),
            (1, ALIVE),
            (1, ALIVE),
            (1, DEAD),
            (1, DEAD),
            (1, None),
            (1, None),
        ]);
        let timeline = BallStatusTimeline::new(samples, 100.0, 2.0).unwrap();
        let clock = VideoClock::linear(10.0);
        let annotations = [point_annotation("p", 1)];

        let csv_path = dir.path().join("annotations.csv");
        write_annotations_only(&annotations, &csv_path, 4, &clock, Some(&timeline)).unwrap();
        let mut reader = csv::Reader::from_path(&csv_path).unwrap();
        let header = reader.headers().unwrap().clone();
        assert_eq!(&header[4], "Annotation_Label", "earlier columns stay put");
        assert_eq!(&header[7], "ball_status");
        let statuses: Vec<String> = reader
            .records()
            .map(|record| record.unwrap()[7].to_string())
            .collect();
        assert_eq!(statuses, ["alive", "dead", "", "dead"]);

        let json_path = dir.path().join("annotations.json");
        write_annotations_only(&annotations, &json_path, 4, &clock, Some(&timeline)).unwrap();
        let rows: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(&json_path).unwrap()).unwrap();
        let statuses: Vec<&Value> = rows.iter().map(|row| &row["ball_status"]).collect();
        assert_eq!(
            statuses,
            [
                &json!("alive"),
                &json!("dead"),
                &Value::Null,
                &json!("dead")
            ]
        );

        // Without a ball status the file is what it always was.
        write_annotations_only(&annotations, &csv_path, 4, &clock, None).unwrap();
        let mut reader = csv::Reader::from_path(&csv_path).unwrap();
        assert_eq!(reader.headers().unwrap().len(), 7);
    }

    #[test]
    fn ball_status_is_read_from_the_active_dataset() {
        let dir = tempdir().unwrap();
        let duck = DuckDb::new();
        duck.connect(dir.path().join("tracking.duckdb")).unwrap();
        duck.init_schema().unwrap();
        assert!(duck.imported_ball_status("p").unwrap().is_empty());

        // Only a dataset with player positions can be active; this is frame 100.
        stage_csv_import(
            &duck,
            "p",
            &[TrackingFrame {
                frame_id: 100,
                timestamp: 0.0,
                players: vec![PlayerPosition {
                    player_id: "1".to_string(),
                    team_id: "Home".to_string(),
                    side: Some(crate::models::TeamSide::Home),
                    x: 0.0,
                    y: 0.0,
                }],
                ball: None,
                attributes: HashMap::new(),
            }],
        );
        let statuses = [Some(" Dead"), Some("ALIVE"), Some("paused"), None];
        let frames: Vec<ProviderFrameSample> = (0_i64..)
            .zip(statuses)
            .map(|(index, status)| ProviderFrameSample {
                frame_id: index,
                provider_frame_id: index.to_string(),
                // Out of frame order, so the query has to sort by time.
                timestamp_ms: 400 - index * 100,
                absolute_timestamp_ms: None,
                period_id: 1,
                period_time_ms: 0,
                ball_status: status.map(str::to_string),
                ball_possession: None,
                is_gap_fill: false,
                players: Vec::new(),
                ball: None,
            })
            .collect();
        duck.append_provider_frames("p", "csv-dataset", &frames)
            .unwrap();

        let read = duck.imported_ball_status("p").unwrap();
        let seen: Vec<_> = read.iter().map(|s| (s.timestamp_ms, s.dead)).collect();
        assert_eq!(
            seen,
            [
                (0, None),
                (100, None),
                (200, None),
                (300, ALIVE),
                (400, DEAD)
            ],
            "any other word is unknown, not alive"
        );
        assert!(duck.imported_ball_status("other").unwrap().is_empty());
    }

    #[test]
    fn annotations_only_rejects_a_non_positive_fps() {
        let dir = tempdir().unwrap();
        let output = dir.path().join("annotations.csv");
        assert!(write_annotations_only(&[], &output, 3, &VideoClock::linear(0.0), None).is_err());
        assert!(!output.exists());
    }

    #[test]
    fn annotations_sharing_a_start_frame_load_in_a_stable_order() {
        let dir = tempdir().unwrap();
        let sqlite = setup_sqlite(&dir.path().join("project.sqlite"));
        let ids = sqlite
            .with_conn(|conn| {
                conn.execute(
                    "INSERT INTO projects (id, name, video_path) VALUES ('p', 'P', '/v.mp4')",
                    [],
                )?;
                for (id, end) in [("b", 9), ("a", 9), ("c", 5)] {
                    conn.execute(
                        "INSERT INTO annotations (id, project_id, category, label, start_frame, end_frame, coder_id, scheme_version)
                         VALUES (?, 'p', 'Phase', ?, 1, ?, 'me', 'v1')",
                        rusqlite::params![id, id, end],
                    )?;
                }
                load_project_annotations(conn, "p")
            })
            .unwrap()
            .into_iter()
            .map(|annotation| annotation.id)
            .collect::<Vec<_>>();
        assert_eq!(ids, vec!["c", "a", "b"]);
    }

    // ── Video clock (PTS frame index) ──

    use crate::commands::frame_index::FrameIndex;

    fn frame_index(fps: f64, pts_ms: Vec<i64>) -> FrameIndex {
        FrameIndex {
            fps,
            count: pts_ms.len() as u32,
            pts_ms,
        }
    }

    /// A variable-frame-rate index: nominally 10 fps, but frame 3 is shown at
    /// 400 ms instead of 300 ms.
    fn vfr_index() -> FrameIndex {
        frame_index(10.0, vec![0, 100, 200, 400, 500])
    }

    #[test]
    fn uniform_indexes_keep_the_linear_clock() {
        assert_eq!(VideoClock::resolve(None, 25.0), VideoClock::linear(25.0));
        let cfr_25 = frame_index(25.0, (0..500).map(|i| i * 40).collect());
        assert_eq!(
            VideoClock::resolve(Some(cfr_25), 25.0),
            VideoClock::linear(25.0)
        );
        // 29.97 fps rounded to whole milliseconds is up to 0.5 ms off.
        let ntsc = 30_000.0 / 1001.0;
        let cfr_2997 = frame_index(
            ntsc,
            (0..2000)
                .map(|i| (i as f64 * 1000.0 / ntsc).round() as i64)
                .collect(),
        );
        assert_eq!(
            VideoClock::resolve(Some(cfr_2997), ntsc),
            VideoClock::linear(ntsc)
        );
        assert_eq!(
            VideoClock::resolve(Some(frame_index(25.0, Vec::new())), 25.0),
            VideoClock::linear(25.0)
        );
    }

    /// The player numbered the frames through the cached index. The rate it
    /// reports can still be the 30 fps it assumes before the video has loaded
    /// (or when the video never loads), and that is not the index's rate.
    #[test]
    fn a_uniform_index_keeps_its_own_rate() {
        let cfr_25 = frame_index(25.0, (0..500).map(|i| i * 40).collect());
        let clock = VideoClock::resolve(Some(cfr_25), 30.0);
        assert_eq!(clock, VideoClock::linear(25.0));
        assert_eq!(clock.seconds_of_frame(250.0), 10.0);
        // An index that states no rate has only the player's to go by.
        let unrated = frame_index(0.0, (0..500).map(|i| i * 40).collect());
        assert_eq!(
            VideoClock::resolve(Some(unrated), 25.0),
            VideoClock::linear(25.0)
        );
    }

    #[test]
    fn a_non_uniform_index_is_followed() {
        let clock = VideoClock::resolve(Some(vfr_index()), 10.0);
        assert!(matches!(clock, VideoClock::Pts { .. }));
        assert_eq!(clock.seconds_of_frame(3.0), 0.4);
        // Past the index it extrapolates at the index rate.
        assert!((clock.seconds_of_frame(6.0) - 0.7).abs() < 1e-9);
        // A constant-rate video that starts late is not uniform either.
        let late_start = frame_index(25.0, (0..10).map(|i| 500 + i * 40).collect());
        assert_eq!(
            VideoClock::resolve(Some(late_start), 25.0).seconds_of_frame(0.0),
            0.5
        );
    }

    /// The same fixture and expectations as `frameNav.test.ts`
    /// ("presentationTimeOfFrame matches the export clock"): the player, clip
    /// cuts and this export must turn a frame number into the same time.
    #[test]
    fn pts_clock_matches_the_player_frame_mapping() {
        let clock = VideoClock::resolve(Some(frame_index(30.0, vec![0, 33, 70, 100])), 30.0);
        assert!(matches!(clock, VideoClock::Pts { .. }));
        assert_eq!(clock.seconds_of_frame(0.0), 0.0);
        assert_eq!(clock.seconds_of_frame(2.0), 0.07);
        assert_eq!(clock.seconds_of_frame(3.0), 0.1);
        assert!((clock.seconds_of_frame(4.0) - (0.1 + 1.0 / 30.0)).abs() < 1e-9);
        assert!((clock.seconds_of_frame(6.0) - (0.1 + 3.0 / 30.0)).abs() < 1e-9);
    }

    /// Same expectations as `frameOfTime` in `frameNav.ts`.
    #[test]
    fn frame_at_seconds_is_the_frame_the_player_shows() {
        let clock = VideoClock::resolve(Some(frame_index(30.0, vec![0, 33, 70, 100])), 30.0);
        assert_eq!(clock.frame_at_seconds(-1.0), 0);
        assert_eq!(clock.frame_at_seconds(0.0), 0);
        // Half a millisecond early still shows the frame stored as 33 ms.
        assert_eq!(clock.frame_at_seconds(0.0329), 1);
        assert_eq!(clock.frame_at_seconds(0.069), 1);
        assert_eq!(clock.frame_at_seconds(0.0696), 2);
        assert_eq!(clock.frame_at_seconds(5.0), 3);
        assert_eq!(VideoClock::linear(25.0).frame_at_seconds(0.079), 1);
        assert_eq!(VideoClock::linear(25.0).frame_at_seconds(10.0), 250);
    }

    #[test]
    fn a_vfr_point_annotation_lands_on_its_presentation_time() {
        let rows = timestamps(25.0, 20); // 0.00 .. 0.76 s
        let annotation = [point_annotation("p", 3)];

        let linear =
            annotations_by_frame_index(&rows, &annotation, 0.0, 1.0, &VideoClock::linear(10.0));
        let pts = annotations_by_frame_index(
            &rows,
            &annotation,
            0.0,
            1.0,
            &VideoClock::resolve(Some(vfr_index()), 10.0),
        );
        assert_eq!(linear[7], vec![0], "0.3 s on the linear clock");
        assert_eq!(pts[10], vec![0], "0.4 s where the player showed frame 3");
        assert!(pts[7].is_empty());
    }

    #[test]
    fn a_range_ending_after_the_last_indexed_frame_keeps_its_final_rows() {
        let rows = timestamps(10.0, 6); // 0.0 .. 0.5 s
        let clock = VideoClock::resolve(Some(vfr_index()), 10.0);
        // Ends at frame 5 == count: extrapolated to 0.6 s.
        let by_frame =
            annotations_by_frame_index(&rows, &[range_annotation("r", 3, 5)], 0.0, 1.0, &clock);
        let covered: Vec<usize> = (0..rows.len())
            .filter(|row| !by_frame[*row].is_empty())
            .collect();
        assert_eq!(covered, vec![4, 5]);
    }

    #[test]
    fn annotations_only_timestamps_follow_the_index() {
        let dir = tempdir().unwrap();
        let output = dir.path().join("annotations.json");
        let clock = VideoClock::resolve(Some(vfr_index()), 10.0);
        write_annotations_only(&[], &output, 5, &clock, None).unwrap();
        let rows: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(&output).unwrap()).unwrap();
        let stamps: Vec<f64> = rows
            .iter()
            .map(|row| row["Timestamp"].as_f64().unwrap())
            .collect();
        assert_eq!(stamps, vec![0.0, 0.1, 0.2, 0.4, 0.5]);
    }

    #[test]
    fn export_inputs_read_the_players_cached_index() {
        let dir = tempdir().unwrap();
        let project_dir = dir.path().canonicalize().unwrap();
        let video = project_dir.join("match.mov");
        std::fs::write(&video, b"video").unwrap();
        let inputs = ExportInputs {
            project_dir: project_dir.clone(),
            project_id: "p".into(),
            video_path: video.to_string_lossy().into_owned(),
            sync_offset_ms: 0.0,
            drift_rate: 1.0,
            annotations: Vec::new(),
        };
        assert_eq!(inputs.clock(10.0), VideoClock::linear(10.0), "no cache yet");

        // What `build_frame_index` would have written for the player.
        let canonical_video = video.canonicalize().unwrap();
        std::fs::create_dir_all(project_dir.join("proxies")).unwrap();
        write_player_index(&project_dir, &canonical_video, &vfr_index());

        assert!(matches!(inputs.clock(10.0), VideoClock::Pts { .. }));
    }

    #[test]
    fn a_moved_projects_export_follows_the_index_of_the_video_inside_it() {
        let parent = tempdir().unwrap();
        let before = parent.path().canonicalize().unwrap().join("match");
        std::fs::create_dir_all(before.join("proxies")).unwrap();
        std::fs::write(before.join("live.mp4"), b"video").unwrap();
        let db = setup_sqlite(&before.join("project.sqlite"));
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO projects (id, name, video_path, created_at, updated_at)
                 VALUES ('p', 'P', 'live.mp4', '2024', '2024')",
                [],
            )?;
            Ok(())
        })
        .unwrap();
        db.close();
        let after = before.with_file_name("match-on-another-computer");
        std::fs::rename(&before, &after).unwrap();

        // The index is keyed by the video's full path, so the player builds it
        // again where the project is now.
        let video = after.join("live.mp4").canonicalize().unwrap();
        write_player_index(&after, &video, &vfr_index());

        let db = setup_sqlite(&after.join("project.sqlite"));
        let inputs = read_export_inputs(&db, &after.to_string_lossy()).unwrap();
        assert_eq!(
            inputs.clock(10.0),
            VideoClock::resolve(Some(vfr_index()), 10.0)
        );
        assert!(matches!(inputs.clock(10.0), VideoClock::Pts { .. }));
    }

    fn write_player_index(project_dir: &Path, video: &Path, index: &FrameIndex) {
        let digest = <sha2::Sha256 as sha2::Digest>::digest(video.to_string_lossy().as_bytes());
        let hash = digest[..8]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        let stem = video.file_stem().unwrap().to_string_lossy();
        std::fs::write(
            project_dir
                .join("proxies")
                .join(format!("{stem}-{hash}.index.json")),
            serde_json::to_vec(index).unwrap(),
        )
        .unwrap();
    }

    // ── Windowed streaming ──

    #[test]
    fn the_window_size_does_not_change_the_fused_export() {
        let dir = tempdir().unwrap();
        let project_id = "native-fused";
        let sqlite = setup_sqlite(&dir.path().join("project.sqlite"));
        let duck = DuckDb::new();
        duck.connect(":memory:").unwrap();
        duck.init_schema().unwrap();
        setup_native_fused_fixture(&duck, &sqlite, project_id);
        let annotations = sqlite
            .with_conn(|conn| load_project_annotations(conn, project_id))
            .unwrap();
        let sync = ExportSyncParams {
            sync_offset_ms: 0.0,
            drift_rate: 1.0,
            clock: VideoClock::linear(25.0),
        };

        for extension in ["csv", "json"] {
            let outputs: Vec<Vec<u8>> = [1, 2, 7, usize::MAX]
                .into_iter()
                .map(|window| {
                    let path = dir.path().join(format!("fused-{window}.{extension}"));
                    write_fused_export_windowed(
                        &duck,
                        &annotations,
                        &path,
                        project_id,
                        &sync,
                        window,
                    )
                    .unwrap();
                    std::fs::read(&path).unwrap()
                })
                .collect();
            assert!(outputs[0].len() > 100);
            // Ball motion crosses every boundary at window 1 and 2.
            assert!(
                outputs.windows(2).all(|pair| pair[0] == pair[1]),
                "{extension} output depends on the window size"
            );
        }
    }

    #[test]
    fn windows_partition_every_frame_once() {
        let duck = DuckDb::new();
        duck.connect(":memory:").unwrap();
        duck.init_schema().unwrap();
        let frames: Vec<TrackingFrame> = [1, 2, 3, 1_000_000, 1_000_001]
            .into_iter()
            .map(|frame_id| TrackingFrame {
                frame_id,
                timestamp: f64::from(frame_id) / 25.0,
                players: vec![PlayerPosition {
                    player_id: "p1".into(),
                    team_id: "Home".into(),
                    side: Some(crate::models::TeamSide::Home),
                    x: 1.0,
                    y: 2.0,
                }],
                ball: None,
                attributes: HashMap::new(),
            })
            .collect();
        stage_csv_import(&duck, "p", &frames);

        let windows = duck.imported_tracking_frame_windows("p", 2).unwrap();
        assert_eq!(
            windows,
            vec![(1, 2), (3, 1_000_000), (1_000_001, 1_000_001)]
        );
        let streamed: Vec<i32> = WindowedFrames::new(&duck, "p", &windows)
            .map(|frame| frame.unwrap().frame_id)
            .collect();
        let whole: Vec<i32> = duck
            .get_all_imported_tracking_frames("p")
            .unwrap()
            .into_iter()
            .map(|frame| frame.frame_id)
            .collect();
        assert_eq!(streamed, whole);
    }
}
