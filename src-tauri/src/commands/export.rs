use crate::db::{DuckDb, SqliteDb};
use crate::error::{AppError, AppResult};
use crate::models::{provider_event_ordinal, Annotation, ProviderExportFile, ProviderExportKind};
use crate::provider_export::{export_active_provider_data, is_databallpy_type, write_atomically};
use crate::utils::path::{validate_parent_path, validate_path};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use specta::Type;
use std::collections::{BTreeSet, HashMap};
use std::io::Write;
use std::path::Path;
use tauri::Manager;

/// Absolute export time for a frame, taken from the adapter's own wall clock.
///
/// Falls back to the relative timestamp for a dataset that records no absolute
/// time — a CSV import whose source column held relative seconds.
fn absolute_timestamp_sec(frame: &crate::models::TrackingFrame) -> f64 {
    frame
        .attributes
        .get(crate::db::ABSOLUTE_TIMESTAMP_ATTRIBUTE)
        .and_then(|value| value.parse::<f64>().ok())
        .map(|milliseconds| milliseconds / 1000.0)
        .unwrap_or(frame.timestamp)
}

/// Check if the output path wants JSON format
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
    /// `video_fps` is the rate the player reports; it is the linear rate and
    /// the extrapolation rate when the index carries none.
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
            Self::linear(video_fps)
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

    /// Presentation time in seconds of video frame `frame`.
    ///
    /// Past the last indexed frame the index is extrapolated at its rate, so a
    /// range ending on the frame after the last still reaches it. Frames before
    /// 0 stay linear (negative), outside every extent.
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
    ordinal: Option<i64>,
    canonical_event_id: String,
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
                "SELECT event.frame_id, raw.ordinal, event.source_event_id,
                        event.canonical_event_id, event.event_type,
                        event.sync_confidence
                   FROM provider_events AS event
                   LEFT JOIN provider_raw_events AS raw
                     ON raw.project_id = event.project_id
                    AND raw.dataset_id = event.dataset_id
                    AND raw.source_event_id = event.source_event_id
                  WHERE event.project_id = ? AND event.dataset_id = ?
                    AND event.frame_id IS NOT NULL
                  ORDER BY event.frame_id, raw.ordinal",
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
        let rows = statement
            .query_map(duckdb::params![project_id, dataset_id], |row| {
                Ok((
                    row.get::<_, i32>(0)?,
                    SyncedProviderEvent {
                        ordinal: provider_event_ordinal(
                            row.get::<_, Option<i64>>(1)?,
                            &row.get::<_, String>(2)?,
                        ),
                        canonical_event_id: row.get(3)?,
                        event_type: row.get(4)?,
                        sync_confidence: row.get(5)?,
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
    let databallpro_event_ids = events
        .iter()
        .map(|event| event.canonical_event_id.as_str())
        .collect::<Vec<_>>()
        .join(";");

    let databallpy_link = events
        .iter()
        .find(|event| is_databallpy_type(&event.event_type));
    ProviderEventCells {
        databallpy_event: (!databallpy_event.is_empty()).then_some(databallpy_event),
        event_id: databallpy_link.and_then(|event| event.ordinal),
        sync_certainty: databallpy_link.and_then(|event| event.sync_confidence),
        databallpro_event: (!databallpro_event.is_empty()).then_some(databallpro_event),
        databallpro_event_ids: (!databallpro_event_ids.is_empty()).then_some(databallpro_event_ids),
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
/// Delegates to `provider_export`'s layout so the two exports name the same
/// player identically. They used to disagree — this path joined the roster but
/// did not sanitize or map `0`/`1`, so the same player could be `home_7` in one
/// file and `Home Team FC_7` in the other, and joining the two on column name
/// silently dropped rows.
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
/// ## Why this is not "round the frame number and compare"
///
/// The previous implementation mapped each tracking row forward onto a video
/// frame — `((t - offset) / drift * fps).round()` — and matched a point
/// annotation with `video_frame == start_frame`. Whenever the video runs faster
/// than the tracking, that rounded mapping cannot produce every video frame
/// number, and an annotation sitting on an unreachable number matched nothing
/// and vanished from the export. It is not an edge case: live capture records
/// at 30 fps (`commands/live/ffmpeg.rs`) and provider tracking is typically
/// 25 Hz, which leaves one video frame in six unreachable; 10 Hz tracking
/// against 25 fps video leaves 60% of them unreachable.
///
/// So the containment is inverted. Each annotation is converted to the data
/// clock once, and a point annotation attaches to the single tracking row whose
/// span `[t_k, t_k+1)` contains it. Every annotation inside the tracking extent
/// therefore lands on exactly one row at any cadence ratio, and two annotations
/// that fall in the same row simply both appear there — which the `"; "`-joined
/// columns already express.
///
/// Ranges keep their existing meaning (a row is active when its own time falls
/// inside the range), minus the rounding.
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
    let mut stmt = sqlite_conn.prepare(
        "SELECT id, project_id, category, subcategory, label, start_frame, end_frame,
         coder_id, scheme_version, notes, tags, clip_path, created_at, updated_at
         FROM annotations WHERE project_id = ?
         ORDER BY start_frame, COALESCE(end_frame, start_frame), id",
    )?;

    let annotations_iter = stmt.query_map([project_id], |row| {
        Ok(Annotation {
            id: row.get(0)?,
            project_id: row.get(1)?,
            category: row.get(2)?,
            subcategory: row.get(3)?,
            label: row.get(4)?,
            start_frame: row.get(5)?,
            end_frame: row.get(6)?,
            coder_id: row.get(7)?,
            scheme_version: row.get(8)?,
            notes: row.get(9)?,
            tags: super::annotation::parse_annotation_tags(row.get(10)?, 10)?,
            clip_path: row.get(11)?,
            created_at: row.get(12)?,
            updated_at: row.get(13)?,
        })
    })?;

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
            // Absolute time already has its own `Timestamp_Absolute` column.
            if key == crate::db::ABSOLUTE_TIMESTAMP_ATTRIBUTE {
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
    let resolve_annotations = |frame_index: usize| -> AnnotationCells {
        AnnotationCells::collect(
            annotation_slots
                .get(frame_index)
                .into_iter()
                .flatten()
                .filter_map(|annotation_index| annotations.get(*annotation_index)),
        )
    };

    // Branch: JSON or CSV
    if is_json_output(output_path) {
        // ── JSON Export ──
        // Streamed one row at a time: the whole match as a `Value` tree plus
        // its pretty-printed string used to cost two more copies of the data.
        write_atomically(output_path, |writer| {
            writer.write_all(b"[")?;
            // Pass 2: rows, window by window.
            let mut ball_motion = BallMotionTracker::default();
            for (frame_index, frame) in
                WindowedFrames::new(project_db, project_id, &windows).enumerate()
            {
                let frame = frame?;
                let mut obj = serde_json::Map::new();
                obj.insert("Frame".into(), json!(frame.frame_id));
                obj.insert(
                    "Timestamp_Absolute".into(),
                    json!(absolute_timestamp_sec(&frame)),
                );
                obj.insert("Timestamp".into(), json!(frame.timestamp));

                // Ball. A missing height is unknown, not "on the ground".
                if let Some(ball) = &frame.ball {
                    obj.insert("Ball_X".into(), json!(ball.x));
                    obj.insert("Ball_Y".into(), json!(ball.y));
                    obj.insert("Ball_Z".into(), json!(ball.z));
                } else {
                    obj.insert("Ball_X".into(), Value::Null);
                    obj.insert("Ball_Y".into(), Value::Null);
                    obj.insert("Ball_Z".into(), Value::Null);
                }

                if is_native_provider {
                    let motion = ball_motion.advance(&frame);
                    obj.insert("ball_vx".into(), json!(motion.vx));
                    obj.insert("ball_vy".into(), json!(motion.vy));
                    obj.insert("ball_velocity".into(), json!(motion.velocity));
                    obj.insert("ball_ax".into(), json!(motion.ax));
                    obj.insert("ball_ay".into(), json!(motion.ay));
                    obj.insert("ball_acceleration".into(), json!(motion.acceleration));
                }

                // Players
                let frame_players = player_positions(&frame, provider_player_prefixes.as_ref());
                for prefix in &unique_players {
                    let position = frame_players.get(prefix);
                    obj.insert(
                        format!("{prefix}_X"),
                        position.map_or(Value::Null, |(x, _)| json!(x)),
                    );
                    obj.insert(
                        format!("{prefix}_Y"),
                        position.map_or(Value::Null, |(_, y)| json!(y)),
                    );
                }

                // Attributes
                for attr in &unique_attributes {
                    obj.insert(
                        attr.clone(),
                        frame
                            .attributes
                            .get(attr)
                            .map_or(Value::Null, |val| json!(val)),
                    );
                }

                // Synchronized provider events, present whenever the active
                // dataset carries an event projection.
                if let Some(events_by_frame) = provider_events_by_frame.as_ref() {
                    let events = events_by_frame
                        .get(&frame.frame_id)
                        .map(Vec::as_slice)
                        .unwrap_or_default();
                    let cells = provider_event_cells(events);
                    obj.insert("databallpy_event".into(), json!(cells.databallpy_event));
                    obj.insert("event_id".into(), json!(cells.event_id));
                    obj.insert("sync_certainty".into(), json!(cells.sync_certainty));
                    obj.insert("databallpro_event".into(), json!(cells.databallpro_event));
                    obj.insert(
                        "databallpro_event_ids".into(),
                        json!(cells.databallpro_event_ids),
                    );
                }

                // Active Annotations
                let cells = resolve_annotations(frame_index);
                obj.insert("Annotation_Category".into(), json!(cells.categories));
                obj.insert("Annotation_Subcategory".into(), json!(cells.subcategories));
                obj.insert("Annotation_Label".into(), json!(cells.labels));
                obj.insert("Annotation_Notes".into(), json!(cells.notes));

                if frame_index > 0 {
                    writer.write_all(b",")?;
                }
                writer.write_all(b"\n  ")?;
                serde_json::to_writer(&mut *writer, &obj)?;
            }
            writer.write_all(b"\n]\n")?;
            Ok(())
        })?;
    } else {
        // ── CSV Export ──
        write_atomically(output_path, |writer| {
            let mut wtr = csv::Writer::from_writer(writer);

            // Header
            let mut header = vec![
                "Frame".to_string(),
                "Timestamp_Absolute".to_string(),
                "Timestamp".to_string(),
                "Ball_X".to_string(),
                "Ball_Y".to_string(),
                "Ball_Z".to_string(),
            ];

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

            // Player headers
            for prefix in &unique_players {
                header.push(format!("{prefix}_X"));
                header.push(format!("{prefix}_Y"));
            }

            // Attribute headers
            for attr in &unique_attributes {
                header.push(attr.clone());
            }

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

            header.push("Annotation_Category".to_string());
            header.push("Annotation_Subcategory".to_string());
            header.push("Annotation_Label".to_string());
            header.push("Annotation_Notes".to_string());

            wtr.write_record(&header)?;

            // Rows
            // Pass 2: rows, window by window.
            let mut ball_motion = BallMotionTracker::default();
            for (frame_index, frame) in
                WindowedFrames::new(project_db, project_id, &windows).enumerate()
            {
                let frame = frame?;
                let mut record = Vec::with_capacity(header.len());

                // Frame Info
                record.push(frame.frame_id.to_string());
                record.push(absolute_timestamp_sec(&frame).to_string());
                record.push(frame.timestamp.to_string());

                // Ball. A missing height is unknown, not "on the ground".
                if let Some(ball) = &frame.ball {
                    record.push(ball.x.to_string());
                    record.push(ball.y.to_string());
                    record.push(optional_cell(ball.z));
                } else {
                    record.push(String::new());
                    record.push(String::new());
                    record.push(String::new());
                }

                if is_native_provider {
                    let motion = ball_motion.advance(&frame);
                    record.push(optional_cell(motion.vx));
                    record.push(optional_cell(motion.vy));
                    record.push(optional_cell(motion.velocity));
                    record.push(optional_cell(motion.ax));
                    record.push(optional_cell(motion.ay));
                    record.push(optional_cell(motion.acceleration));
                }

                // Players
                let frame_players = player_positions(&frame, provider_player_prefixes.as_ref());
                for prefix in &unique_players {
                    let position = frame_players.get(prefix);
                    record.push(optional_cell(position.map(|(x, _)| *x)));
                    record.push(optional_cell(position.map(|(_, y)| *y)));
                }

                // Attributes
                for attr in &unique_attributes {
                    record.push(frame.attributes.get(attr).cloned().unwrap_or_default());
                }

                if let Some(events_by_frame) = provider_events_by_frame.as_ref() {
                    let events = events_by_frame
                        .get(&frame.frame_id)
                        .map(Vec::as_slice)
                        .unwrap_or_default();
                    let cells = provider_event_cells(events);
                    record.push(cells.databallpy_event.unwrap_or_default());
                    record.push(optional_cell(cells.event_id));
                    record.push(optional_cell(cells.sync_certainty));
                    record.push(cells.databallpro_event.unwrap_or_default());
                    record.push(cells.databallpro_event_ids.unwrap_or_default());
                }

                // Active Annotations
                let cells = resolve_annotations(frame_index);
                record.push(cells.categories);
                record.push(cells.subcategories);
                record.push(cells.labels);
                record.push(cells.notes);

                wtr.write_record(&record)?;
            }

            wtr.flush()?;
            Ok(())
        })?;
    }

    Ok(FusedExportSummary {
        row_count: u32::try_from(frame_count).unwrap_or(u32::MAX),
        dropped_annotations: u32::try_from(dropped_annotations).unwrap_or(u32::MAX),
    })
}

/// Empty cell for an unknown value, the value's display form otherwise.
fn optional_cell<T: ToString>(value: Option<T>) -> String {
    value.map(|value| value.to_string()).unwrap_or_default()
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

/// The four `"; "`-joined annotation columns of one export row.
struct AnnotationCells {
    categories: String,
    subcategories: String,
    labels: String,
    notes: String,
}

impl AnnotationCells {
    fn collect<'a>(annotations: impl Iterator<Item = &'a Annotation>) -> Self {
        let mut categories = Vec::new();
        let mut subcategories = Vec::new();
        let mut labels = Vec::new();
        let mut notes = Vec::new();
        for annotation in annotations {
            categories.push(annotation.category.as_str());
            subcategories.push(annotation.subcategory.as_deref().unwrap_or_default());
            labels.push(annotation.label.as_str());
            notes.push(annotation.notes.as_deref().unwrap_or_default());
        }
        Self {
            categories: categories.join("; "),
            subcategories: subcategories.join("; "),
            labels: labels.join("; "),
            notes: notes.join("; "),
        }
    }
}

/// Everything an export reads from the project database.
struct ExportInputs {
    project_dir: std::path::PathBuf,
    project_id: String,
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
/// The lock used to be held for the whole export, queueing every annotation
/// edit behind the DuckDB read and the file write. `with_conn_at` also refuses
/// to read a different project's database than the one `project_dir` names.
fn read_export_inputs(sqlite: &SqliteDb, project_dir: &str) -> AppResult<ExportInputs> {
    let project_dir = validate_path(project_dir)?;
    let sqlite_path = project_dir.join("project.sqlite");
    if !sqlite_path.exists() {
        return Err(AppError::FileNotFound("Project database not found".into()));
    }
    sqlite.with_conn_at(&sqlite_path, |sqlite_conn| {
        let (project_id, video_path, sync_offset_ms, drift_rate): (String, String, f64, f64) =
            sqlite_conn.query_row(
                "SELECT id, video_path, sync_offset_ms, COALESCE(drift_rate, 1.0)
                 FROM projects LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )?;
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
    let project_id: String = sqlite.with_conn_at(&sqlite_path, |connection| {
        Ok(connection.query_row("SELECT id FROM projects LIMIT 1", [], |row| row.get(0))?)
    })?;
    export_active_provider_data(project_db, &project_id, &output_path, kind)
}

/// Video-frame span `[start, end]` an annotation covers in the
/// annotations-only export, or `None` when it lies wholly before frame 0.
///
/// Negative frames clamp to 0 (they used to wrap to ~4.29e9 through `as u32`
/// and matched nothing). An end before its start is treated as a point at the
/// start, which is how the fused export already reads it; the old range test
/// `[start, end)` was empty for it and the annotation silently vanished.
fn annotation_span(annotation: &Annotation) -> Option<(u32, u32)> {
    let start = annotation.start_frame;
    let end = annotation
        .end_frame
        .filter(|end| *end > start)
        .unwrap_or(start);
    if end < 0 {
        return None;
    }
    let clamp = |frame: i32| u32::try_from(frame.max(0)).unwrap_or_default();
    Some((clamp(start), clamp(end)))
}

/// Write the annotations-only export: one row per video frame `0..total_frames`.
///
/// A range annotation is active on `[start, end)`, a point annotation on its
/// start frame. `Timestamp` is the frame's time on `clock`. The file is
/// written atomically, like the fused export.
pub fn write_annotations_only(
    annotations: &[Annotation],
    output_path: &Path,
    total_frames: u32,
    clock: &VideoClock,
) -> AppResult<()> {
    if !clock.is_usable() {
        return Err(AppError::Validation("FPS must be greater than zero".into()));
    }

    // Bucket annotations per frame once rather than scanning every
    // annotation for every frame.
    let frame_slots = usize::try_from(total_frames).unwrap_or(usize::MAX);
    let mut by_frame: Vec<Vec<usize>> = vec![Vec::new(); frame_slots];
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
    let cells_at = |frame_id: u32| {
        AnnotationCells::collect(
            by_frame[frame_id as usize]
                .iter()
                .filter_map(|index| annotations.get(*index)),
        )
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
                writer.write_all(b"\n  ")?;
                serde_json::to_writer(
                    &mut *writer,
                    &json!({
                        "Frame": frame_id,
                        "Timestamp": (timestamp * 10000.0).round() / 10000.0,
                        "Annotation_Category": cells.categories,
                        "Annotation_Subcategory": cells.subcategories,
                        "Annotation_Label": cells.labels,
                        "Annotation_Notes": cells.notes
                    }),
                )?;
            }
            writer.write_all(b"\n]\n")?;
            Ok(())
        })
    } else {
        // ── CSV Export ──
        write_atomically(output_path, |writer| {
            let mut wtr = csv::Writer::from_writer(writer);
            wtr.write_record([
                "Frame",
                "Timestamp",
                "Annotation_Category",
                "Annotation_Subcategory",
                "Annotation_Label",
                "Annotation_Notes",
            ])?;

            for frame_id in 0..total_frames {
                let timestamp = clock.seconds_of_frame(f64::from(frame_id));
                let cells = cells_at(frame_id);
                wtr.write_record([
                    frame_id.to_string(),
                    format!("{timestamp:.4}"),
                    cells.categories,
                    cells.subcategories,
                    cells.labels,
                    cells.notes,
                ])?;
            }

            wtr.flush()?;
            Ok(())
        })
    }
}

/// Export only annotations as a frame-by-frame time series (no tracking data).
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

    write_annotations_only(
        &inputs.annotations,
        &output_path,
        total_frames,
        &inputs.clock(video_fps),
    )?;

    let elapsed = start_time.elapsed().as_secs_f64();
    log::info!("Annotation export completed in {elapsed:.2}s");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{NewProviderDataset, ABSOLUTE_TIMESTAMP_ATTRIBUTE};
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

    fn setup_native_fused_fixture(duck: &DuckDb, sqlite: &SqliteDb, project_id: &str) {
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
            kind: ProviderBundleKind::OptaMatchTgv10,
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
                period_id: None,
                source_system: "fixture".to_string(),
                source_units: "metres".to_string(),
                source_origin: "pitch_centre".to_string(),
                target_origin: "pitch_centre".to_string(),
                pitch_length_m: 105.0,
                pitch_width_m: 68.0,
                source_to_canonical_json: "{}".to_string(),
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
                    canonical_event_id: "canonical-carry".to_string(),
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
                    canonical_event_id: "canonical-pass".to_string(),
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
        assert_eq!(
            value(event_record, "databallpro_event_ids"),
            "canonical-carry;canonical-pass"
        );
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
        assert_eq!(
            row["databallpro_event_ids"],
            "canonical-carry;canonical-pass"
        );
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

        // Init SQLite
        let sqlite = setup_sqlite(&db_path);

        // Init DuckDB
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

        // Check Headers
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
                canonical_event_id: "canon-101".to_string(),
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
                canonical_event_id: "legacy-canonical".to_string(),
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

    #[test]
    fn native_fused_export_uses_the_providers_own_absolute_timestamps() {
        let dir = tempdir().unwrap();
        let sqlite_path = dir.path().join("project.sqlite");
        let csv_path = dir.path().join("fused.csv");
        let json_path = dir.path().join("fused.json");
        let project_id = "native-absolute-time";
        let sqlite = setup_sqlite(&sqlite_path);
        let duck = DuckDb::new();
        duck.connect(":memory:").unwrap();
        duck.init_schema().unwrap();
        setup_native_fused_fixture(&duck, &sqlite, project_id);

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
        let absolute_index = headers
            .iter()
            .position(|header| header == "Timestamp_Absolute")
            .unwrap();
        let relative_index = headers
            .iter()
            .position(|header| header == "Timestamp")
            .unwrap();
        assert!(
            !headers
                .iter()
                .any(|header| header == ABSOLUTE_TIMESTAMP_ATTRIBUTE),
            "the absolute-time attribute must not leak into an extra column"
        );

        let record = reader.records().next().unwrap().unwrap();
        let absolute: f64 = record[absolute_index].parse().unwrap();
        let relative: f64 = record[relative_index].parse().unwrap();
        assert!(relative.abs() < 1e-6);
        // The fixture's first frame carries 1_700_000_000_000 ms. Before this
        // was read from the frame metadata the column collapsed to the relative
        // timestamp, because the epoch was 0.
        assert!(
            (absolute - 1_700_000_000.0).abs() < 1e-3,
            "expected the provider wall-clock time, got {absolute}"
        );

        let rows: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(&json_path).unwrap()).unwrap();
        assert!((rows[0]["Timestamp_Absolute"].as_f64().unwrap() - 1_700_000_000.0).abs() < 1e-3);
        assert!(rows[0].get(ABSOLUTE_TIMESTAMP_ATTRIBUTE).is_none());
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
            tags: Vec::new(),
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

    // ── Atomic writes ──

    fn hidden_leftovers(dir: &Path) -> Vec<String> {
        std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with('.'))
            .collect()
    }

    #[test]
    fn a_failed_write_keeps_the_previous_export_and_leaves_no_temporary() {
        let dir = tempdir().unwrap();
        let output = dir.path().join("fused.csv");
        std::fs::write(&output, "previous,export\n").unwrap();

        let result: AppResult<()> = write_atomically(&output, |writer| {
            writer.write_all(b"half a row")?;
            Err(AppError::Io("disk full".into()))
        });

        assert!(result.is_err());
        assert_eq!(
            std::fs::read_to_string(&output).unwrap(),
            "previous,export\n"
        );
        assert!(hidden_leftovers(dir.path()).is_empty());
    }

    #[test]
    fn a_successful_write_replaces_the_previous_export() {
        let dir = tempdir().unwrap();
        let output = dir.path().join("fused.csv");
        std::fs::write(&output, "previous").unwrap();

        write_atomically(&output, |writer| {
            writer.write_all(b"fresh")?;
            Ok(())
        })
        .unwrap();

        assert_eq!(std::fs::read_to_string(&output).unwrap(), "fresh");
        assert!(hidden_leftovers(dir.path()).is_empty());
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

    #[test]
    fn annotations_only_json_is_one_valid_array() {
        let dir = tempdir().unwrap();
        let output = dir.path().join("annotations.json");
        write_annotations_only(
            &[point_annotation("p", 1)],
            &output,
            3,
            &VideoClock::linear(25.0),
        )
        .unwrap();
        let rows: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(&output).unwrap()).unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[1]["Annotation_Label"], "point-1");
        assert_eq!(rows[1]["Timestamp"], 0.04);
    }

    #[test]
    fn annotations_only_rejects_a_non_positive_fps() {
        let dir = tempdir().unwrap();
        let output = dir.path().join("annotations.csv");
        assert!(write_annotations_only(&[], &output, 3, &VideoClock::linear(0.0)).is_err());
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
        write_annotations_only(&[], &output, 5, &clock).unwrap();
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
