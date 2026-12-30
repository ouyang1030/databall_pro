//! DuckDB frame-lookup queries for the active provider dataset.
//!
//!   - the playback-window reads — frames in a resolved time window, which
//!     is what the Pitch / formation caches hydrate from.
//!   - `get_imported_tracking_frames_between` — frames in a frame-id span,
//!     for streaming exports.
//!
//! Extracted from `db/duckdb.rs` because these are the heaviest
//! row-decoders in the file (they reassemble `TrackingFrame` from a
//! join of `tracking_frames` + `ball_positions`) and stand alone from
//! the write-path / metrics / schema concerns.

use super::duckdb::DuckDb;
use crate::error::{AppError, AppResult};
use crate::models::ProviderBundleKind;
use duckdb::{Connection, OptionalExt};

const STANDARD_PITCH_LENGTH_M: f64 = 105.0;
const STANDARD_PITCH_WIDTH_M: f64 = 68.0;
const TACTICAL_COORDINATE_SPACE: &str = "tactical_standard_105x68_v1";
/// Frame attribute carrying the provider's own wall-clock timestamp. Exports
/// read it instead of re-deriving absolute time from `projects.tracking_epoch`,
/// and keep it out of the exported attribute columns.
pub(crate) const ABSOLUTE_TIMESTAMP_ATTRIBUTE: &str = "absolute_timestamp_ms";

/// Set on a frame whose period was rotated 180° so that home attacks +x. The
/// pitch panel undoes the rotation to match the video; exports leave it out.
pub(crate) const SOURCE_ROTATED_ATTRIBUTE: &str = "source_rotated";
/// What a tracking frame says about the ball.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BallStatusSample {
    pub timestamp_ms: i64,
    /// `0` is outside every period in a source that numbers its periods.
    pub period_id: i32,
    /// `None` when the source does not say, as on a gap-fill frame.
    pub dead: Option<bool>,
}

/// Frames sampled by the positional goalkeeper fallback, matching the sample
/// size the previous in-webview heuristic used.
const GOALKEEPER_SAMPLE_FRAMES: i64 = 500;

pub(super) fn provider_dataset_format(
    conn: &Connection,
    project_id: &str,
    dataset_id: &str,
) -> AppResult<Option<String>> {
    conn.query_row(
        "SELECT MAX(format)
           FROM provider_datasets
          WHERE project_id = ? AND dataset_id = ?",
        duckdb::params![project_id, dataset_id],
        |row| row.get(0),
    )
    .map_err(|error| AppError::Database(error.to_string()))
}

fn provider_dataset_source(
    conn: &Connection,
    project_id: &str,
    dataset_id: &str,
) -> AppResult<String> {
    Ok(provider_dataset_format(conn, project_id, dataset_id)?
        .as_deref()
        .and_then(ProviderBundleKind::parse_kind)
        .map(|kind| kind.tracking_source_name().to_string())
        .unwrap_or_else(|| "provider".to_string()))
}

/// CSV tracking coordinates are measured in their own pitch system and are
/// already in whatever space the CSV author used. Demanding pitch dimensions
/// from them would fail every Pitch and analysis read for the CSV adapter, so
/// they pass through unscaled; native adapters still must record dimensions.
fn dataset_uses_tactical_projection(
    conn: &Connection,
    project_id: &str,
    dataset_id: &str,
) -> AppResult<bool> {
    let format = provider_dataset_format(conn, project_id, dataset_id)?;
    Ok(format.as_deref() != Some(ProviderBundleKind::CanonicalCsv.as_str()))
}

pub(super) fn active_provider_tactical_scale(
    conn: &Connection,
    project_id: &str,
    dataset_id: &str,
) -> AppResult<(f64, f64)> {
    if !dataset_uses_tactical_projection(conn, project_id, dataset_id)? {
        return Ok((1.0, 1.0));
    }

    type PitchExtents = (Option<f64>, Option<f64>, Option<f64>, Option<f64>);

    let query_extents = |domain_filter: bool| -> AppResult<PitchExtents> {
        let domain_clause = if domain_filter {
            " AND domain = 'tracking'"
        } else {
            ""
        };
        conn.query_row(
            &format!(
                "SELECT MIN(pitch_length_m), MAX(pitch_length_m),
                        MIN(pitch_width_m), MAX(pitch_width_m)
                   FROM provider_coordinate_transforms
                  WHERE project_id = ? AND dataset_id = ?{domain_clause}"
            ),
            duckdb::params![project_id, dataset_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .map_err(|error| AppError::Database(error.to_string()))
    };

    let tracking_extents: PitchExtents = query_extents(true)?;
    let (min_length, max_length, min_width, max_width): (
        Option<f64>,
        Option<f64>,
        Option<f64>,
        Option<f64>,
    ) = if tracking_extents.0.is_some() {
        tracking_extents
    } else {
        query_extents(false)?
    };

    let (min_length, max_length, min_width, max_width) =
        match (min_length, max_length, min_width, max_width) {
            (Some(min_length), Some(max_length), Some(min_width), Some(max_width)) => {
                (min_length, max_length, min_width, max_width)
            }
            _ => {
                return Err(AppError::Validation(
                    "Active provider dataset has no recorded pitch dimensions".to_string(),
                ));
            }
        };

    if !min_length.is_finite()
        || !max_length.is_finite()
        || !min_width.is_finite()
        || !max_width.is_finite()
        || min_length <= 0.0
        || min_width <= 0.0
    {
        return Err(AppError::Validation(
            "Active provider tracking pitch dimensions must be positive and finite".to_string(),
        ));
    }
    if (max_length - min_length).abs() > 1e-9 || (max_width - min_width).abs() > 1e-9 {
        return Err(AppError::Validation(
            "Active provider tracking transforms disagree on match pitch dimensions".to_string(),
        ));
    }

    Ok((
        STANDARD_PITCH_LENGTH_M / min_length,
        STANDARD_PITCH_WIDTH_M / min_width,
    ))
}

/// Turn the roster's `side` column into the resolved side carried on the wire.
///
/// The column is `NULL` when a dataset has no roster row for the team, which
/// stays `None`: "this dataset never said" is a different answer from "away",
/// and only one of them is safe to draw.
fn resolve_team_side(
    roster_side: Option<String>,
    team_label: &str,
) -> Option<crate::models::TeamSide> {
    if let Some(side) = roster_side
        .as_deref()
        .and_then(crate::models::TeamSide::from_roster)
    {
        return Some(side);
    }
    // The roster is the authority, but it can be silent: the join misses when
    // a dataset has no `provider_teams` row for a team, and the column can be
    // empty. Falling through to `None` there is not neutral — the frontend
    // renders `null` as "not home", so both teams would draw in the away
    // colour and the home formation would come out empty.
    //
    // So a team whose id *is* the word `home` or `away` still resolves. This
    // is exact matching, not the substring rule this replaced: "Home United"
    // does not become home, which was the whole point. It only fires when no
    // authoritative answer exists, and it agrees with the
    // `COALESCE(NULLIF(side, ''), team_id)` label the same queries select.
    crate::models::TeamSide::from_roster(team_label)
}

/// The dataset's team-id → side map, straight from the roster.
///
/// Queries that read `provider_tracking_frames` without joining the roster
/// (the metrics aggregates, which group by the raw team id) resolve their
/// sides through this instead of pattern-matching the id.
pub(super) fn roster_sides(
    conn: &Connection,
    project_id: &str,
    dataset_id: &str,
) -> AppResult<std::collections::HashMap<String, crate::models::TeamSide>> {
    let mut statement = conn
        .prepare(
            "SELECT team_id, side FROM provider_teams
              WHERE project_id = ? AND dataset_id = ?",
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    let rows = statement
        .query_map(duckdb::params![project_id, dataset_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })
        .map_err(|error| AppError::Database(error.to_string()))?;
    let mut sides = std::collections::HashMap::new();
    for row in rows {
        let (team_id, side) = row.map_err(|error| AppError::Database(error.to_string()))?;
        if let Some(side) = resolve_team_side(side, &team_id) {
            sides.insert(team_id, side);
        }
    }
    Ok(sides)
}

/// Periods whose stored tracking is rotated 180° against the source.
///
/// Frames outside every period have no transform and are stored unrotated, and
/// a CSV import records none at all.
fn rotated_tracking_periods(
    conn: &Connection,
    project_id: &str,
    dataset_id: &str,
) -> AppResult<std::collections::HashSet<i32>> {
    let mut statement = conn
        .prepare(
            "SELECT period_id, source_to_canonical_json
               FROM provider_coordinate_transforms
              WHERE project_id = ? AND dataset_id = ?
                AND domain = 'tracking' AND period_id IS NOT NULL",
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    let rows = statement
        .query_map(duckdb::params![project_id, dataset_id], |row| {
            Ok((row.get::<_, i32>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| AppError::Database(error.to_string()))?;
    let mut periods = std::collections::HashSet::new();
    for row in rows {
        let (period_id, transform) = row.map_err(|error| AppError::Database(error.to_string()))?;
        let transform: serde_json::Value = serde_json::from_str(&transform)
            .map_err(|error| AppError::ParseError(error.to_string()))?;
        if transform["x"]["scale"]
            .as_f64()
            .is_some_and(|scale| scale < 0.0)
        {
            periods.insert(period_id);
        }
    }
    Ok(periods)
}

pub(super) fn project_tactical_coordinate(x: f64, y: f64, scale: (f64, f64)) -> (f64, f64) {
    (x * scale.0, y * scale.1)
}

impl DuckDb {
    /// Whether this project holds tracking rows written before the provider
    /// pipeline and has no dataset to read them through.
    ///
    /// Every read above resolves via `active_provider_dataset_id` and returns
    /// nothing without one, and pre-pipeline rows are deliberately not
    /// migrated. Without this the two cases — "never imported anything" and
    /// "imported, but in a format this build no longer reads" — are the same
    /// blank panel, and only one of them is fixed by re-importing.
    pub fn has_unreadable_pre_pipeline_tracking(&self, project_id: &str) -> AppResult<bool> {
        if self.active_provider_dataset_id(project_id)?.is_some() {
            return Ok(false);
        }
        self.with_conn(|conn| {
            let count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM (
                         SELECT 1 FROM tracking_frames
                          WHERE project_id = ? AND COALESCE(source, 'csv') = 'csv'
                          LIMIT 1
                     )",
                    [project_id],
                    |row| row.get(0),
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(count > 0)
        })
    }

    /// Query tracking frame at a specific timestamp (in seconds)
    /// Returns the frame closest to the given timestamp
    #[cfg(test)]
    pub fn get_frame_at_timestamp(
        &self,
        project_id: &str,
        timestamp_sec: f64,
    ) -> AppResult<Option<crate::models::TrackingFrame>> {
        let Some(dataset_id) = self.active_provider_dataset_id(project_id)? else {
            return Ok(None);
        };
        self.with_conn(|conn| {
            let tactical_scale = active_provider_tactical_scale(conn, project_id, &dataset_id)?;

            let timestamp_ms = (timestamp_sec * 1000.0) as i64;

            // Closest frame by timestamp.
            let frame_info: Option<(i32, i64)> = conn
                .prepare(
                    r#"
                    SELECT frame_id, timestamp_ms
                    FROM provider_frame_metadata
                    WHERE project_id = ? AND dataset_id = ?
                    ORDER BY ABS(timestamp_ms - ?)
                    LIMIT 1
                    "#,
                )
                .map_err(|e| AppError::Database(e.to_string()))?
                .query_row(
                    [
                        &project_id as &dyn duckdb::ToSql,
                        &dataset_id,
                        &timestamp_ms,
                    ],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(|e| AppError::Database(e.to_string()))?;

            let Some((frame_id, actual_ts)) = frame_info else {
                return Ok(None);
            };

            // COALESCE keeps the raw team id when a dataset records no team roster,
            // which is how CSV import presents its Home/Away columns.
            let players: Vec<crate::models::PlayerPosition> = conn
                .prepare(
                    r#"
                    SELECT tracking.player_id,
                           COALESCE(NULLIF(team.side, ''), tracking.team_id) AS team_side,
                           team.side AS roster_side,
                           tracking.x, tracking.y
                    FROM provider_tracking_frames AS tracking
                    LEFT JOIN provider_teams AS team
                      ON team.project_id = tracking.project_id
                     AND team.dataset_id = tracking.dataset_id
                     AND team.team_id = tracking.team_id
                    WHERE tracking.project_id = ?
                      AND tracking.dataset_id = ?
                      AND tracking.frame_id = ?
                    "#,
                )
                .map_err(|e| AppError::Database(e.to_string()))?
                .query_map(
                    [&project_id as &dyn duckdb::ToSql, &dataset_id, &frame_id],
                    |row| {
                        let (x, y) =
                            project_tactical_coordinate(row.get(3)?, row.get(4)?, tactical_scale);
                        Ok(crate::models::PlayerPosition {
                            player_id: row.get(0)?,
                            team_id: row.get(1)?,
                            side: resolve_team_side(
                                row.get::<_, Option<String>>(2)?,
                                &row.get::<_, String>(1)?,
                            ),
                            x,
                            y,
                        })
                    },
                )
                .map_err(|e| AppError::Database(e.to_string()))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| AppError::Database(e.to_string()))?;

            let ball: Option<crate::models::BallPosition> = conn
                .prepare(
                    r#"
                    SELECT x, y, z
                    FROM provider_ball_positions
                    WHERE project_id = ? AND dataset_id = ? AND frame_id = ?
                    "#,
                )
                .map_err(|e| AppError::Database(e.to_string()))?
                .query_row(
                    [&project_id as &dyn duckdb::ToSql, &dataset_id, &frame_id],
                    |row| {
                        let (x, y) =
                            project_tactical_coordinate(row.get(0)?, row.get(1)?, tactical_scale);
                        Ok(crate::models::BallPosition {
                            x,
                            y,
                            z: row.get::<_, Option<f64>>(2)?,
                        })
                    },
                )
                .optional()
                .map_err(|e| AppError::Database(e.to_string()))?;

            // Provider frame semantics; never the video-AI tables.
            let mut attributes = std::collections::HashMap::new();
            let metadata = conn
                .query_row(
                    "SELECT period_id, period_time_ms, ball_status, ball_possession
                     FROM provider_frame_metadata
                     WHERE project_id = ? AND dataset_id = ? AND frame_id = ?",
                    [&project_id as &dyn duckdb::ToSql, &dataset_id, &frame_id],
                    |row| {
                        Ok((
                            row.get::<_, i32>(0)?,
                            row.get::<_, i64>(1)?,
                            row.get::<_, Option<String>>(2)?,
                            row.get::<_, Option<String>>(3)?,
                        ))
                    },
                )
                .optional()
                .map_err(|e| AppError::Database(e.to_string()))?;
            if let Some((period_id, period_time_ms, ball_status, ball_possession)) = metadata {
                attributes.insert("period_id".to_string(), period_id.to_string());
                attributes.insert("period_time_ms".to_string(), period_time_ms.to_string());
                if let Some(value) = ball_status {
                    attributes.insert("ball_status".to_string(), value);
                }
                if let Some(value) = ball_possession {
                    attributes.insert("team_possession".to_string(), value.clone());
                    attributes.insert("ball_possession".to_string(), value);
                }
            }
            attributes.insert(
                "source".to_string(),
                provider_dataset_source(conn, project_id, &dataset_id)?,
            );
            attributes.insert(
                "coordinate_space".to_string(),
                TACTICAL_COORDINATE_SPACE.to_string(),
            );

            Ok(Some(crate::models::TrackingFrame {
                frame_id,
                timestamp: actual_ts as f64 / 1000.0,
                players,
                ball,
                attributes,
            }))
        })
    }

    #[cfg(test)]
    pub fn get_all_imported_tracking_frames(
        &self,
        project_id: &str,
    ) -> AppResult<Vec<crate::models::TrackingFrame>> {
        self.get_imported_tracking_frames_between(project_id, i64::MIN, i64::MAX)
    }

    /// Frame-id spans `[first, last]` of at most `frames_per_window` frames
    /// each, covering every frame of the active dataset in ascending order.
    ///
    /// Spans are cut from the actual ids, not from the id range, so a large id
    /// jump between halves costs nothing. A frame counts when it has a player
    /// row or a metadata row — the same frames the whole-match read assembles.
    pub fn imported_tracking_frame_windows(
        &self,
        project_id: &str,
        frames_per_window: usize,
    ) -> AppResult<Vec<(i64, i64)>> {
        let Some(dataset_id) = self.active_provider_dataset_id(project_id)? else {
            return Ok(Vec::new());
        };
        let frame_ids = self.with_conn(|conn| {
            let mut statement = conn
                .prepare(
                    "SELECT frame_id FROM provider_frame_metadata
                      WHERE project_id = ? AND dataset_id = ?
                     UNION
                     SELECT frame_id FROM provider_tracking_frames
                      WHERE project_id = ? AND dataset_id = ?
                     ORDER BY 1",
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            let rows = statement
                .query_map(
                    duckdb::params![project_id, dataset_id, project_id, dataset_id],
                    |row| row.get::<_, i64>(0),
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|error| AppError::Database(error.to_string()))
        })?;
        Ok(frame_ids
            .chunks(frames_per_window.max(1))
            .filter_map(|chunk| Some((*chunk.first()?, *chunk.last()?)))
            .collect())
    }

    /// Ball status of every frame of the active dataset, in time order.
    pub fn imported_ball_status(&self, project_id: &str) -> AppResult<Vec<BallStatusSample>> {
        let Some(dataset_id) = self.active_provider_dataset_id(project_id)? else {
            return Ok(Vec::new());
        };
        self.with_conn(|conn| {
            let mut statement = conn
                .prepare(
                    "SELECT timestamp_ms, period_id, lower(trim(ball_status))
                       FROM provider_frame_metadata
                      WHERE project_id = ? AND dataset_id = ?
                      ORDER BY timestamp_ms, frame_id",
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            let rows = statement
                .query_map(duckdb::params![project_id, dataset_id], |row| {
                    Ok(BallStatusSample {
                        timestamp_ms: row.get(0)?,
                        period_id: row.get(1)?,
                        dead: match row.get::<_, Option<String>>(2)?.as_deref() {
                            Some("dead") => Some(true),
                            Some("alive") => Some(false),
                            _ => None,
                        },
                    })
                })
                .map_err(|error| AppError::Database(error.to_string()))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|error| AppError::Database(error.to_string()))
        })
    }

    /// Frames with `frame_id` in `[first, last]` of the active dataset,
    /// assembled the same way for every read path.
    pub fn get_imported_tracking_frames_between(
        &self,
        project_id: &str,
        first: i64,
        last: i64,
    ) -> AppResult<Vec<crate::models::TrackingFrame>> {
        let Some(dataset_id) = self.active_provider_dataset_id(project_id)? else {
            return Ok(Vec::new());
        };
        self.with_conn(|conn| {
            collect_tracking_frames(
                conn,
                project_id,
                &dataset_id,
                FrameSpan::Ids { first, last },
            )
        })
    }

    /// Time extent and frame count of the active tracking dataset.
    pub fn tracking_extent(
        &self,
        project_id: &str,
    ) -> AppResult<Option<crate::models::TrackingExtent>> {
        let Some(dataset_id) = self.active_provider_dataset_id(project_id)? else {
            return Ok(None);
        };
        self.with_conn(|conn| tracking_extent(conn, project_id, &dataset_id))
    }

    /// Tracking frames covering `[start_sec, end_sec]` plus the frames
    /// immediately outside it, so callers can interpolate across the edges.
    pub fn get_tracking_window(
        &self,
        project_id: &str,
        start_sec: f64,
        end_sec: f64,
    ) -> AppResult<crate::models::TrackingWindow> {
        if !start_sec.is_finite() || !end_sec.is_finite() || end_sec < start_sec {
            return Err(AppError::Validation(
                "Tracking window requires a finite, non-inverted range".to_string(),
            ));
        }
        let Some(dataset_id) = self.active_provider_dataset_id(project_id)? else {
            return Ok(crate::models::TrackingWindow {
                frames: Vec::new(),
                requested_start: start_sec,
                requested_end: end_sec,
                extent: None,
            });
        };
        self.with_conn(|conn| {
            let extent = tracking_extent(conn, project_id, &dataset_id)?;
            let start_ms = (start_sec * 1000.0).floor() as i64;
            let end_ms = (end_sec * 1000.0).ceil() as i64;
            let bounds = window_bounds(conn, project_id, &dataset_id, start_ms, end_ms)?;
            let frames = match bounds {
                Some(bounds) => collect_tracking_frames(
                    conn,
                    project_id,
                    &dataset_id,
                    FrameSpan::Window(bounds),
                )?,
                None => Vec::new(),
            };
            Ok(crate::models::TrackingWindow {
                frames,
                requested_start: start_sec,
                requested_end: end_sec,
                extent,
            })
        })
    }
}

impl DuckDb {
    /// Distinct players in the active tracking dataset, in the same team-side
    /// space Pitch and the analysis dialogs render.
    pub fn tracked_players(
        &self,
        project_id: &str,
    ) -> AppResult<Vec<crate::models::TrackedPlayer>> {
        let Some(dataset_id) = self.active_provider_dataset_id(project_id)? else {
            return Ok(Vec::new());
        };
        self.with_conn(|conn| {
            let mut statement = conn
                .prepare(
                    "SELECT DISTINCT tracking.player_id,
                            COALESCE(NULLIF(team.side, ''), tracking.team_id) AS team_side,
                            team.side AS roster_side
                       FROM provider_tracking_frames AS tracking
                       LEFT JOIN provider_teams AS team
                         ON team.project_id = tracking.project_id
                        AND team.dataset_id = tracking.dataset_id
                        AND team.team_id = tracking.team_id
                      WHERE tracking.project_id = ? AND tracking.dataset_id = ?
                      ORDER BY team_side, tracking.player_id",
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            let rows = statement
                .query_map(duckdb::params![project_id, &dataset_id], |row| {
                    Ok(crate::models::TrackedPlayer {
                        player_id: row.get(0)?,
                        team_id: row.get(1)?,
                        side: resolve_team_side(
                            row.get::<_, Option<String>>(2)?,
                            &row.get::<_, String>(1)?,
                        ),
                    })
                })
                .map_err(|error| AppError::Database(error.to_string()))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|error| AppError::Database(error.to_string()))
        })
    }

    /// Every recorded position of one player, projected exactly like the Pitch
    /// read path. Timestamps let callers apply annotation time filters without
    /// holding whole frames.
    pub fn player_track(
        &self,
        project_id: &str,
        team_id: &str,
        player_id: &str,
    ) -> AppResult<Vec<crate::models::TrackedPlayerPoint>> {
        let Some(dataset_id) = self.active_provider_dataset_id(project_id)? else {
            return Ok(Vec::new());
        };
        self.with_conn(|conn| {
            let tactical_scale = active_provider_tactical_scale(conn, project_id, &dataset_id)?;
            let mut statement = conn
                .prepare(
                    "SELECT tracking.timestamp_ms, tracking.x, tracking.y
                       FROM provider_tracking_frames AS tracking
                       LEFT JOIN provider_teams AS team
                         ON team.project_id = tracking.project_id
                        AND team.dataset_id = tracking.dataset_id
                        AND team.team_id = tracking.team_id
                      WHERE tracking.project_id = ? AND tracking.dataset_id = ?
                        AND COALESCE(NULLIF(team.side, ''), tracking.team_id) = ?
                        AND tracking.player_id = ?
                      ORDER BY tracking.frame_id",
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            let params: Vec<&dyn duckdb::ToSql> =
                vec![&project_id, &dataset_id, &team_id, &player_id];
            let rows = statement
                .query_map(params.as_slice(), |row| {
                    let timestamp_ms: i64 = row.get(0)?;
                    let (x, y) =
                        project_tactical_coordinate(row.get(1)?, row.get(2)?, tactical_scale);
                    Ok(crate::models::TrackedPlayerPoint {
                        timestamp: timestamp_ms as f64 / 1000.0,
                        x,
                        y,
                    })
                })
                .map_err(|error| AppError::Database(error.to_string()))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|error| AppError::Database(error.to_string()))
        })
    }

    /// Goalkeepers as the provider classified them, when it classified any.
    ///
    /// Match/TGV carries explicit goalkeeper actor codes; TRACAB does not, so
    /// this returns `None` there and the positional fallback runs.
    fn recorded_goalkeepers(
        &self,
        project_id: &str,
    ) -> AppResult<Option<crate::models::TrackedGoalkeepers>> {
        let Some(dataset_id) = self.active_provider_dataset_id(project_id)? else {
            return Ok(None);
        };
        self.with_conn(|conn| {
            let mut statement = conn
                .prepare(
                    "SELECT LOWER(side), player_id
                       FROM provider_players
                      WHERE project_id = ? AND dataset_id = ? AND is_goalkeeper
                      ORDER BY side, player_id",
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            let rows = statement
                .query_map(duckdb::params![project_id, dataset_id], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(|error| AppError::Database(error.to_string()))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| AppError::Database(error.to_string()))?;
            let pick = |side: &str| {
                rows.iter()
                    .find(|(candidate, _)| candidate == side)
                    .map(|(_, player_id)| player_id.clone())
            };
            let (home_player_id, away_player_id) = (pick("home"), pick("away"));
            // Only trust the provider when it named a keeper for both sides;
            // a half-filled answer is worse than the positional heuristic.
            if home_player_id.is_none() || away_player_id.is_none() {
                return Ok(None);
            }
            Ok(Some(crate::models::TrackedGoalkeepers {
                home_player_id,
                away_player_id,
            }))
        })
    }

    /// Goalkeepers, from the provider's own classification when it records one,
    /// otherwise the players most often furthest back in their own half.
    ///
    /// The positional fallback samples ~`GOALKEEPER_SAMPLE_FRAMES` frames like
    /// the previous webview heuristic did. Ranking every frame instead costs
    /// over a second on a 25 Hz match — on the project-open path — and does not
    /// change the answer.
    pub fn tracked_goalkeepers(
        &self,
        project_id: &str,
    ) -> AppResult<crate::models::TrackedGoalkeepers> {
        if let Some(recorded) = self.recorded_goalkeepers(project_id)? {
            return Ok(recorded);
        }
        let Some(dataset_id) = self.active_provider_dataset_id(project_id)? else {
            return Ok(crate::models::TrackedGoalkeepers {
                home_player_id: None,
                away_player_id: None,
            });
        };
        // Team labels come from the two-row teams table when there is one;
        // scanning every tracking row for distinct sides costs 250 ms on a
        // 25 Hz match and answers the same question.
        let team_labels = self.with_conn(|conn| {
            let mut statement = conn
                .prepare(
                    "SELECT DISTINCT COALESCE(NULLIF(side, ''), team_id)
                       FROM provider_teams
                      WHERE project_id = ? AND dataset_id = ?
                      ORDER BY 1",
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            let labels = statement
                .query_map(duckdb::params![project_id, &dataset_id], |row| {
                    row.get::<_, String>(0)
                })
                .map_err(|error| AppError::Database(error.to_string()))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(labels)
        })?;
        let team_labels = if team_labels.is_empty() {
            self.tracked_players(project_id)?
                .into_iter()
                .map(|player| player.team_id)
                .collect()
        } else {
            team_labels
        };
        // `team_labels` is `COALESCE(side, team_id)`, so a dataset with a roster
        // hands us the resolved side and this reads it rather than pattern
        // matching an id. One without a roster has no authoritative answer at
        // all, and the positional fallback below then runs against whichever
        // label sorted first — the same two teams, possibly swapped, which is
        // strictly better than confidently mislabelling on a substring.
        let home_team = team_labels
            .iter()
            .find(|label| {
                crate::models::TeamSide::from_roster(label) == Some(crate::models::TeamSide::Home)
            })
            .or_else(|| team_labels.first())
            .cloned();
        let away_team = team_labels
            .iter()
            .find(|team_id| Some(*team_id) != home_team.as_ref())
            .cloned();
        let frame_count = self
            .tracking_extent(project_id)?
            .map(|extent| extent.frame_count)
            .unwrap_or_default();
        let sample_step = (frame_count / GOALKEEPER_SAMPLE_FRAMES).max(1);
        self.with_conn(|conn| {
            let resolve = |team_id: &str, deepest_is_lowest_x: bool| -> AppResult<_> {
                let order = if deepest_is_lowest_x { "ASC" } else { "DESC" };
                let sql = format!(
                    "WITH extremes AS (
                         SELECT tracking.frame_id, tracking.player_id,
                                ROW_NUMBER() OVER (
                                    PARTITION BY tracking.frame_id
                                    ORDER BY tracking.x {order}, tracking.player_id
                                ) AS rank
                           FROM provider_tracking_frames AS tracking
                           LEFT JOIN provider_teams AS team
                             ON team.project_id = tracking.project_id
                            AND team.dataset_id = tracking.dataset_id
                            AND team.team_id = tracking.team_id
                          WHERE tracking.project_id = ? AND tracking.dataset_id = ?
                            AND COALESCE(NULLIF(team.side, ''), tracking.team_id) = ?
                            AND tracking.frame_id % ? = 0
                     )
                     SELECT player_id FROM extremes WHERE rank = 1
                      GROUP BY player_id ORDER BY COUNT(*) DESC, player_id LIMIT 1"
                );
                let params: Vec<&dyn duckdb::ToSql> =
                    vec![&project_id, &dataset_id, &team_id, &sample_step];
                let mut statement = conn
                    .prepare(sql.as_str())
                    .map_err(|error| AppError::Database(error.to_string()))?;
                statement
                    .query_row(params.as_slice(), |row| row.get::<_, String>(0))
                    .optional()
                    .map_err(|error| AppError::Database(error.to_string()))
            };
            Ok(crate::models::TrackedGoalkeepers {
                home_player_id: match home_team.as_deref() {
                    Some(team_id) => resolve(team_id, true)?,
                    None => None,
                },
                away_player_id: match away_team.as_deref() {
                    Some(team_id) => resolve(team_id, false)?,
                    None => None,
                },
            })
        })
    }
}

/// Inclusive timestamp and frame-id bounds of a resolved window.
#[derive(Debug, Clone, Copy)]
struct WindowBounds {
    start_ms: i64,
    end_ms: i64,
    min_frame_id: i64,
    max_frame_id: i64,
}

fn tracking_extent(
    conn: &Connection,
    project_id: &str,
    dataset_id: &str,
) -> AppResult<Option<crate::models::TrackingExtent>> {
    let (start_ms, end_ms, frame_count): (Option<i64>, Option<i64>, i64) = conn
        .query_row(
            "SELECT MIN(timestamp_ms), MAX(timestamp_ms), COUNT(*)
               FROM provider_frame_metadata
              WHERE project_id = ? AND dataset_id = ?",
            duckdb::params![project_id, dataset_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    let (Some(start_ms), Some(end_ms)) = (start_ms, end_ms) else {
        return Ok(None);
    };
    Ok(Some(crate::models::TrackingExtent {
        start_timestamp: start_ms as f64 / 1000.0,
        end_timestamp: end_ms as f64 / 1000.0,
        frame_count,
    }))
}

/// Widen the requested range to the neighbouring frames and resolve the
/// frame-id span those timestamps cover. Returns `None` when the range and its
/// neighbours contain no frames at all.
fn window_bounds(
    conn: &Connection,
    project_id: &str,
    dataset_id: &str,
    start_ms: i64,
    end_ms: i64,
) -> AppResult<Option<WindowBounds>> {
    let previous: Option<i64> = conn
        .query_row(
            "SELECT MAX(timestamp_ms) FROM provider_frame_metadata
              WHERE project_id = ? AND dataset_id = ? AND timestamp_ms < ?",
            duckdb::params![project_id, dataset_id, start_ms],
            |row| row.get(0),
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    let next: Option<i64> = conn
        .query_row(
            "SELECT MIN(timestamp_ms) FROM provider_frame_metadata
              WHERE project_id = ? AND dataset_id = ? AND timestamp_ms > ?",
            duckdb::params![project_id, dataset_id, end_ms],
            |row| row.get(0),
        )
        .map_err(|error| AppError::Database(error.to_string()))?;

    let widened_start = previous.unwrap_or(start_ms).min(start_ms);
    let widened_end = next.unwrap_or(end_ms).max(end_ms);
    let (min_frame_id, max_frame_id): (Option<i64>, Option<i64>) = conn
        .query_row(
            "SELECT MIN(frame_id), MAX(frame_id) FROM provider_frame_metadata
              WHERE project_id = ? AND dataset_id = ?
                AND timestamp_ms BETWEEN ? AND ?",
            duckdb::params![project_id, dataset_id, widened_start, widened_end],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    let (Some(min_frame_id), Some(max_frame_id)) = (min_frame_id, max_frame_id) else {
        return Ok(None);
    };
    Ok(Some(WindowBounds {
        start_ms: widened_start,
        end_ms: widened_end,
        min_frame_id,
        max_frame_id,
    }))
}

/// Which frames `collect_tracking_frames` assembles.
#[derive(Debug, Clone, Copy)]
enum FrameSpan {
    /// A resolved time window (player rows and metadata by timestamp, ball by
    /// frame id), for the playback-window reads.
    Window(WindowBounds),
    /// Frames with ids in `[first, last]`, for streaming exports: disjoint
    /// spans partition the dataset with no overlap.
    Ids { first: i64, last: i64 },
}

impl FrameSpan {
    /// Extra `WHERE` clause and its parameters on a table's timestamp or,
    /// for `ball`, its frame id. `prefix` qualifies the columns.
    fn clause(&self, prefix: &str, by_frame_id: bool) -> (String, Vec<i64>) {
        match *self {
            Self::Window(bounds) if by_frame_id => (
                format!(" AND {prefix}frame_id BETWEEN ? AND ?"),
                vec![bounds.min_frame_id, bounds.max_frame_id],
            ),
            Self::Window(bounds) => (
                format!(" AND {prefix}timestamp_ms BETWEEN ? AND ?"),
                vec![bounds.start_ms, bounds.end_ms],
            ),
            Self::Ids { first, last } => (
                format!(" AND {prefix}frame_id BETWEEN ? AND ?"),
                vec![first, last],
            ),
        }
    }
}

/// Shared frame assembler. The time-window read and the frame-id read differ
/// only by `span`, so both produce byte-identical frames for a frame id.
fn collect_tracking_frames(
    conn: &Connection,
    project_id: &str,
    dataset_id: &str,
    span: FrameSpan,
) -> AppResult<Vec<crate::models::TrackingFrame>> {
    let tactical_scale = active_provider_tactical_scale(conn, project_id, dataset_id)?;
    let source_name = provider_dataset_source(conn, project_id, dataset_id)?;

    let (player_clause, player_bounds) = span.clause("tracking.", false);
    // 1. Player rows. COALESCE keeps the raw team id for datasets without a
    // team roster, which is how CSV import presents its Home/Away columns.
    let player_sql = format!(
        r#"
        SELECT tracking.frame_id, tracking.timestamp_ms,
               tracking.player_id,
               COALESCE(NULLIF(team.side, ''), tracking.team_id) AS team_side,
               team.side AS roster_side,
               tracking.x, tracking.y
        FROM provider_tracking_frames AS tracking
        LEFT JOIN provider_teams AS team
          ON team.project_id = tracking.project_id
         AND team.dataset_id = tracking.dataset_id
         AND team.team_id = tracking.team_id
        WHERE tracking.project_id = ? AND tracking.dataset_id = ?{player_clause}
        ORDER BY tracking.frame_id
        "#
    );
    let mut player_stmt = conn
        .prepare(player_sql.as_str())
        .map_err(|e| AppError::Database(e.to_string()))?;

    // Temporary storage: FrameID -> (Timestamp, Players)
    use std::collections::HashMap;
    let mut frames_map: HashMap<i32, (i64, Vec<crate::models::PlayerPosition>)> = HashMap::new();

    let mut params: Vec<&dyn duckdb::ToSql> = vec![&project_id, &dataset_id];
    params.extend(
        player_bounds
            .iter()
            .map(|bound| bound as &dyn duckdb::ToSql),
    );
    {
        let player_iter = player_stmt
            .query_map(params.as_slice(), |row| {
                let frame_id: i32 = row.get(0)?;
                let timestamp_ms: i64 = row.get(1)?;
                let (x, y) = project_tactical_coordinate(row.get(5)?, row.get(6)?, tactical_scale);
                let player = crate::models::PlayerPosition {
                    player_id: row.get(2)?,
                    team_id: row.get(3)?,
                    side: resolve_team_side(
                        row.get::<_, Option<String>>(4)?,
                        &row.get::<_, String>(3)?,
                    ),
                    x,
                    y,
                };
                Ok((frame_id, timestamp_ms, player))
            })
            .map_err(|e| AppError::Database(e.to_string()))?;

        for result in player_iter {
            let (frame_id, timestamp_ms, player) =
                result.map_err(|e| AppError::Database(e.to_string()))?;
            let entry = frames_map
                .entry(frame_id)
                .or_insert((timestamp_ms, Vec::new()));
            entry.0 = timestamp_ms;
            entry.1.push(player);
        }
    }

    // 2. Ball rows for the same frames, keyed by frame id.
    let (ball_clause, ball_bounds) = span.clause("", true);
    let ball_sql = format!(
        r#"
        SELECT frame_id, x, y, z
        FROM provider_ball_positions
        WHERE project_id = ? AND dataset_id = ?{ball_clause}
        "#
    );
    let mut ball_stmt = conn
        .prepare(ball_sql.as_str())
        .map_err(|e| AppError::Database(e.to_string()))?;

    let mut balls_map: HashMap<i32, crate::models::BallPosition> = HashMap::new();

    let mut ball_params: Vec<&dyn duckdb::ToSql> = vec![&project_id, &dataset_id];
    ball_params.extend(ball_bounds.iter().map(|bound| bound as &dyn duckdb::ToSql));
    {
        let ball_iter = ball_stmt
            .query_map(ball_params.as_slice(), |row| {
                let (x, y) = project_tactical_coordinate(row.get(1)?, row.get(2)?, tactical_scale);
                Ok((
                    row.get::<_, i32>(0)?,
                    crate::models::BallPosition {
                        x,
                        y,
                        z: row.get::<_, Option<f64>>(3)?,
                    },
                ))
            })
            .map_err(|e| AppError::Database(e.to_string()))?;

        for result in ball_iter {
            let (frame_id, ball) = result.map_err(|e| AppError::Database(e.to_string()))?;
            balls_map.insert(frame_id, ball);
        }
    }

    // 3. Per-frame semantics for the same span.
    let rotated_periods = rotated_tracking_periods(conn, project_id, dataset_id)?;
    let mut attr_map: HashMap<i32, HashMap<String, String>> = HashMap::new();
    let (attr_clause, attr_bounds) = span.clause("", false);
    let attr_sql = format!(
        "SELECT frame_id, timestamp_ms, period_id, period_time_ms,
                ball_status, ball_possession, absolute_timestamp_ms
           FROM provider_frame_metadata
          WHERE project_id = ? AND dataset_id = ?{attr_clause}"
    );
    let mut attr_stmt = conn
        .prepare(attr_sql.as_str())
        .map_err(|e| AppError::Database(e.to_string()))?;
    let mut attr_params: Vec<&dyn duckdb::ToSql> = vec![&project_id, &dataset_id];
    attr_params.extend(attr_bounds.iter().map(|bound| bound as &dyn duckdb::ToSql));
    let attr_iter = attr_stmt
        .query_map(attr_params.as_slice(), |row| {
            Ok((
                row.get::<_, i32>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i32>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, Option<i64>>(6)?,
            ))
        })
        .map_err(|e| AppError::Database(e.to_string()))?;
    for result in attr_iter {
        let (
            frame_id,
            timestamp_ms,
            period_id,
            period_time_ms,
            ball_status,
            ball_possession,
            absolute_timestamp_ms,
        ) = result.map_err(|e| AppError::Database(e.to_string()))?;
        frames_map
            .entry(frame_id)
            .or_insert((timestamp_ms, Vec::new()));
        let mut attributes = HashMap::from([
            ("period_id".to_string(), period_id.to_string()),
            ("period_time_ms".to_string(), period_time_ms.to_string()),
        ]);
        if let Some(value) = ball_status {
            attributes.insert("ball_status".to_string(), value);
        }
        if let Some(value) = ball_possession {
            attributes.insert("team_possession".to_string(), value.clone());
            attributes.insert("ball_possession".to_string(), value);
        }
        if rotated_periods.contains(&period_id) {
            attributes.insert(SOURCE_ROTATED_ATTRIBUTE.to_string(), "true".to_string());
        }
        // The provider adapters know the real wall-clock time of a frame, so
        // exports read it from here instead of reconstructing it from an epoch.
        if let Some(value) = absolute_timestamp_ms {
            attributes.insert(ABSOLUTE_TIMESTAMP_ATTRIBUTE.to_string(), value.to_string());
        }
        attr_map.insert(frame_id, attributes);
    }

    // 4. Assemble frames.
    let mut frames: Vec<crate::models::TrackingFrame> = frames_map
        .into_iter()
        .map(|(frame_id, (timestamp_ms, players))| {
            let mut attributes = attr_map.remove(&frame_id).unwrap_or_default();
            attributes.insert("source".to_string(), source_name.clone());
            attributes.insert(
                "coordinate_space".to_string(),
                TACTICAL_COORDINATE_SPACE.to_string(),
            );
            crate::models::TrackingFrame {
                frame_id,
                timestamp: timestamp_ms as f64 / 1000.0,
                players,
                ball: balls_map.remove(&frame_id),
                attributes,
            }
        })
        .collect();

    frames.sort_by_key(|frame| frame.frame_id);

    Ok(frames)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn insert_transform(
        conn: &Connection,
        transform_id: &str,
        domain: &str,
        length: f64,
        width: f64,
    ) {
        conn.execute(
            "INSERT INTO provider_coordinate_transforms
                (project_id, dataset_id, transform_id, domain, period_id,
                 source_system, source_units, source_origin, target_origin,
                 pitch_length_m, pitch_width_m, source_to_canonical_json,
                 canonical_to_source_json, orientation_policy,
                 normalization_version, provenance_json)
             VALUES ('project', 'dataset', ?, ?, NULL, 'fixture', 'metres',
                     'pitch_centre', 'pitch_centre', ?, ?, '{}', '{}',
                     'home_attacks_left_to_right', 'test', '{}')",
            duckdb::params![transform_id, domain, length, width],
        )
        .unwrap();
    }

    #[test]
    fn tactical_projection_scales_centre_boundaries_and_out_of_bounds() {
        let scale = (
            STANDARD_PITCH_LENGTH_M / 106.0,
            STANDARD_PITCH_WIDTH_M / 69.0,
        );

        assert_eq!(project_tactical_coordinate(0.0, 0.0, scale), (0.0, 0.0));

        let boundary = project_tactical_coordinate(53.0, 34.5, scale);
        assert!((boundary.0 - 52.5).abs() < 1e-9);
        assert!((boundary.1 - 34.0).abs() < 1e-9);

        let out_of_bounds = project_tactical_coordinate(54.0, 35.0, scale);
        assert!(out_of_bounds.0 > 52.5);
        assert!(out_of_bounds.1 > 34.0);
    }

    #[test]
    fn tactical_scale_falls_back_to_event_transform_pitch_dimensions() {
        let database = DuckDb::new();
        database.connect(":memory:").unwrap();
        database.init_schema().unwrap();

        database
            .with_conn(|conn| {
                insert_transform(conn, "home-events", "events_home", 106.0, 69.0);
                insert_transform(conn, "away-events", "events_away", 106.0, 69.0);
                let scale = active_provider_tactical_scale(conn, "project", "dataset")?;
                assert!((scale.0 - STANDARD_PITCH_LENGTH_M / 106.0).abs() < 1e-9);
                assert!((scale.1 - STANDARD_PITCH_WIDTH_M / 69.0).abs() < 1e-9);
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn tactical_scale_prefers_tracking_dimensions_when_available() {
        let database = DuckDb::new();
        database.connect(":memory:").unwrap();
        database.init_schema().unwrap();

        database
            .with_conn(|conn| {
                insert_transform(conn, "events", "events_home", 100.0, 60.0);
                insert_transform(conn, "tracking", "tracking", 106.0, 69.0);
                let scale = active_provider_tactical_scale(conn, "project", "dataset")?;
                assert!((scale.0 - STANDARD_PITCH_LENGTH_M / 106.0).abs() < 1e-9);
                assert!((scale.1 - STANDARD_PITCH_WIDTH_M / 69.0).abs() < 1e-9);
                Ok(())
            })
            .unwrap();
    }
}
