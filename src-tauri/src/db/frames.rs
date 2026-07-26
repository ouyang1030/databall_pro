//! DuckDB frame-lookup queries — single-frame seek and full-clip read.
//!
//!   - `get_frame_at_timestamp` — closest frame to a given second, used
//!     by the synchronization tools that overlay tracking on the video.
//!   - `get_all_imported_tracking_frames` — provider-only bulk load for a
//!     project, used to hydrate the Pitch / formation caches.
//!
//! Extracted from `db/duckdb.rs` because these are the two heaviest
//! row-decoders in the file (both reassemble `TrackingFrame` from a
//! join of `tracking_frames` + `ball_positions`) and stand alone from
//! the write-path / metrics / schema concerns.

use super::duckdb::DuckDb;
use crate::error::{AppError, AppResult};
use crate::models::ProviderBundleKind;
use duckdb::Connection;

const STANDARD_PITCH_LENGTH_M: f64 = 105.0;
const STANDARD_PITCH_WIDTH_M: f64 = 68.0;
const TACTICAL_COORDINATE_SPACE: &str = "tactical_standard_105x68_v1";
/// Frames sampled by the positional goalkeeper fallback, matching the sample
/// size the previous in-webview heuristic used.
const GOALKEEPER_SAMPLE_FRAMES: i64 = 500;

/// Legacy CSV datasets carry no provider pitch metadata, so their rows are
/// already in whatever space the CSV author used. Demanding pitch dimensions
/// from them would fail every Pitch and analysis read for the CSV adapter, so
/// they pass through unscaled; native adapters still must record dimensions.
fn dataset_uses_tactical_projection(
    conn: &Connection,
    project_id: &str,
    dataset_id: &str,
) -> AppResult<bool> {
    // MAX keeps this a single-row query even when no dataset row exists, so an
    // unregistered dataset keeps the native tactical-projection requirements.
    let format: Option<String> = conn
        .query_row(
            "SELECT MAX(format)
               FROM provider_datasets
              WHERE project_id = ? AND dataset_id = ?",
            duckdb::params![project_id, dataset_id],
            |row| row.get(0),
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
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

pub(super) fn project_tactical_coordinate(x: f64, y: f64, scale: (f64, f64)) -> (f64, f64) {
    (x * scale.0, y * scale.1)
}

impl DuckDb {
    /// Query tracking frame at a specific timestamp (in seconds)
    /// Returns the frame closest to the given timestamp
    pub fn get_frame_at_timestamp(
        &self,
        project_id: &str,
        timestamp_sec: f64,
    ) -> AppResult<Option<crate::models::TrackingFrame>> {
        let active_dataset = self.active_provider_dataset_id(project_id)?;
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;

        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;
        let tactical_scale = active_dataset
            .as_deref()
            .map(|dataset_id| active_provider_tactical_scale(conn, project_id, dataset_id))
            .transpose()?
            .unwrap_or((1.0, 1.0));

        let timestamp_ms = (timestamp_sec * 1000.0) as i64;

        // Find the closest frame_id by timestamp
        let frame_info: Option<(i32, i64, String)> =
            if let Some(dataset_id) = active_dataset.as_deref() {
                let mut stmt = conn
                    .prepare(
                        r#"
                    SELECT frame_id, timestamp_ms, 'provider' AS source
                    FROM provider_frame_metadata
                    WHERE project_id = ? AND dataset_id = ?
                    ORDER BY ABS(timestamp_ms - ?)
                    LIMIT 1
                    "#,
                    )
                    .map_err(|e| AppError::Database(e.to_string()))?;
                stmt.query_row(
                    [
                        &project_id as &dyn duckdb::ToSql,
                        &dataset_id,
                        &timestamp_ms,
                    ],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .ok()
            } else {
                let mut stmt = conn
                    .prepare(
                        r#"
                SELECT frame_id, timestamp_ms, COALESCE(source, 'csv') AS source
                FROM tracking_frames
                WHERE project_id = ?
                  AND COALESCE(source, 'csv') = 'csv'
                ORDER BY ABS(timestamp_ms - ?)
                LIMIT 1
                "#,
                    )
                    .map_err(|e| AppError::Database(e.to_string()))?;
                stmt.query_row([&project_id as &dyn duckdb::ToSql, &timestamp_ms], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                })
                .ok()
            };

        let Some((frame_id, actual_ts, source)) = frame_info else {
            return Ok(None);
        };

        // Get all imported provider players for this frame. COALESCE protects
        // legacy CSV rows whose team_id is missing.
        let players: Vec<crate::models::PlayerPosition> = if let Some(dataset_id) =
            active_dataset.as_deref()
        {
            let mut player_stmt = conn
                .prepare(
                    r#"
                    SELECT tracking.player_id,
                           COALESCE(NULLIF(team.side, ''), tracking.team_id) AS team_side,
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
                .map_err(|e| AppError::Database(e.to_string()))?;
            player_stmt
                .query_map(
                    [&project_id as &dyn duckdb::ToSql, &dataset_id, &frame_id],
                    |row| {
                        let (x, y) =
                            project_tactical_coordinate(row.get(2)?, row.get(3)?, tactical_scale);
                        Ok(crate::models::PlayerPosition {
                            player_id: row.get(0)?,
                            team_id: row.get(1)?,
                            x,
                            y,
                        })
                    },
                )
                .map_err(|e| AppError::Database(e.to_string()))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| AppError::Database(e.to_string()))?
        } else {
            let mut player_stmt = conn
                .prepare(
                    r#"
                SELECT player_id, COALESCE(team_id, 'Unknown') AS team_id, x, y
                FROM tracking_frames
                WHERE project_id = ? AND frame_id = ?
                  AND COALESCE(source, 'csv') = 'csv'
                "#,
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            player_stmt
                .query_map([&project_id as &dyn duckdb::ToSql, &frame_id], |row| {
                    Ok(crate::models::PlayerPosition {
                        player_id: row.get(0)?,
                        team_id: row.get(1)?,
                        x: row.get(2)?,
                        y: row.get(3)?,
                    })
                })
                .map_err(|e| AppError::Database(e.to_string()))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| AppError::Database(e.to_string()))?
        };

        // Get ball position for this frame
        let ball: Option<crate::models::BallPosition> = if let Some(dataset_id) =
            active_dataset.as_deref()
        {
            let mut ball_stmt = conn
                .prepare(
                    r#"
                    SELECT x, y, z
                    FROM provider_ball_positions
                    WHERE project_id = ? AND dataset_id = ? AND frame_id = ?
                    "#,
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            ball_stmt
                .query_row(
                    [&project_id as &dyn duckdb::ToSql, &dataset_id, &frame_id],
                    |row| {
                        let (x, y) =
                            project_tactical_coordinate(row.get(0)?, row.get(1)?, tactical_scale);
                        Ok(crate::models::BallPosition {
                            x,
                            y,
                            z: row.get(2).ok(),
                        })
                    },
                )
                .ok()
        } else {
            let mut ball_stmt = conn
                .prepare(
                    r#"
                SELECT x, y, z
                FROM ball_positions
                WHERE project_id = ? AND frame_id = ?
                "#,
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            ball_stmt
                .query_row([&project_id as &dyn duckdb::ToSql, &frame_id], |row| {
                    Ok(crate::models::BallPosition {
                        x: row.get(0)?,
                        y: row.get(1)?,
                        z: row.get(2).ok(),
                    })
                })
                .ok()
        };

        // Get provider frame semantics without consulting the video-AI tables.
        let mut attributes = std::collections::HashMap::new();
        if let Some(dataset_id) = active_dataset.as_deref() {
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
                .ok();
            if let Some((period_id, period_time_ms, ball_status, ball_possession)) = metadata {
                attributes.insert("period_id".to_string(), period_id.to_string());
                attributes.insert("period_time_ms".to_string(), period_time_ms.to_string());
                if let Some(value) = ball_status {
                    attributes.insert("ball_status".to_string(), value);
                }
                if let Some(value) = ball_possession {
                    attributes.insert("ball_possession".to_string(), value);
                }
            }
        } else {
            let attributes_json: Option<String> = conn
                .query_row(
                    "SELECT attributes FROM frames_metadata
                     WHERE project_id = ? AND frame_id = ?",
                    [&project_id as &dyn duckdb::ToSql, &frame_id],
                    |row| row.get(0),
                )
                .ok();
            if let Some(json_str) = attributes_json {
                attributes = serde_json::from_str(&json_str).unwrap_or_default();
            }
        }
        attributes.insert("source".to_string(), source);
        if active_dataset.is_some() {
            attributes.insert(
                "coordinate_space".to_string(),
                TACTICAL_COORDINATE_SPACE.to_string(),
            );
        }

        Ok(Some(crate::models::TrackingFrame {
            frame_id,
            timestamp: actual_ts as f64 / 1000.0,
            players,
            ball,
            attributes,
        }))
    }

    pub fn get_all_imported_tracking_frames(
        &self,
        project_id: &str,
    ) -> AppResult<Vec<crate::models::TrackingFrame>> {
        let active_dataset = self.active_provider_dataset_id(project_id)?;
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;
        collect_tracking_frames(conn, project_id, active_dataset.as_deref(), None)
    }

    /// Time extent and frame count of the active tracking dataset.
    pub fn tracking_extent(
        &self,
        project_id: &str,
    ) -> AppResult<Option<crate::models::TrackingExtent>> {
        let active_dataset = self.active_provider_dataset_id(project_id)?;
        self.with_conn(|conn| tracking_extent(conn, project_id, active_dataset.as_deref()))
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
        let active_dataset = self.active_provider_dataset_id(project_id)?;
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;
        let dataset = active_dataset.as_deref();
        let extent = tracking_extent(conn, project_id, dataset)?;
        let start_ms = (start_sec * 1000.0).floor() as i64;
        let end_ms = (end_sec * 1000.0).ceil() as i64;
        let bounds = window_bounds(conn, project_id, dataset, start_ms, end_ms)?;
        let frames = match bounds {
            Some(bounds) => collect_tracking_frames(conn, project_id, dataset, Some(bounds))?,
            None => Vec::new(),
        };
        Ok(crate::models::TrackingWindow {
            frames,
            requested_start: start_sec,
            requested_end: end_sec,
            extent,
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
        let active_dataset = self.active_provider_dataset_id(project_id)?;
        self.with_conn(|conn| {
            let active_dataset = active_dataset.as_deref();
            let sql = match active_dataset {
                Some(_) => {
                    "SELECT DISTINCT tracking.player_id,
                            COALESCE(NULLIF(team.side, ''), tracking.team_id) AS team_side
                       FROM provider_tracking_frames AS tracking
                       LEFT JOIN provider_teams AS team
                         ON team.project_id = tracking.project_id
                        AND team.dataset_id = tracking.dataset_id
                        AND team.team_id = tracking.team_id
                      WHERE tracking.project_id = ? AND tracking.dataset_id = ?
                      ORDER BY team_side, tracking.player_id"
                }
                None => {
                    "SELECT DISTINCT player_id, COALESCE(team_id, 'Unknown') AS team_id
                       FROM tracking_frames
                      WHERE project_id = ? AND COALESCE(source, 'csv') = 'csv'
                      ORDER BY team_id, player_id"
                }
            };
            let mut statement = conn
                .prepare(sql)
                .map_err(|error| AppError::Database(error.to_string()))?;
            let rows = statement
                .query_map(
                    dataset_params(&project_id, &active_dataset).as_slice(),
                    |row| {
                        Ok(crate::models::TrackedPlayer {
                            player_id: row.get(0)?,
                            team_id: row.get(1)?,
                        })
                    },
                )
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
        let active_dataset = self.active_provider_dataset_id(project_id)?;
        self.with_conn(|conn| {
            let active_dataset = active_dataset.as_deref();
            let tactical_scale = active_dataset
                .map(|dataset_id| active_provider_tactical_scale(conn, project_id, dataset_id))
                .transpose()?
                .unwrap_or((1.0, 1.0));
            let sql = match active_dataset {
                Some(_) => {
                    "SELECT tracking.timestamp_ms, tracking.x, tracking.y
                       FROM provider_tracking_frames AS tracking
                       LEFT JOIN provider_teams AS team
                         ON team.project_id = tracking.project_id
                        AND team.dataset_id = tracking.dataset_id
                        AND team.team_id = tracking.team_id
                      WHERE tracking.project_id = ? AND tracking.dataset_id = ?
                        AND COALESCE(NULLIF(team.side, ''), tracking.team_id) = ?
                        AND tracking.player_id = ?
                      ORDER BY tracking.frame_id"
                }
                None => {
                    "SELECT timestamp_ms, x, y
                       FROM tracking_frames
                      WHERE project_id = ? AND COALESCE(source, 'csv') = 'csv'
                        AND COALESCE(team_id, 'Unknown') = ? AND player_id = ?
                      ORDER BY frame_id"
                }
            };
            let mut statement = conn
                .prepare(sql)
                .map_err(|error| AppError::Database(error.to_string()))?;
            let mut params = dataset_params(&project_id, &active_dataset);
            params.push(&team_id);
            params.push(&player_id);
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

    /// Frames that carry legacy CSV event attributes.
    ///
    /// Native datasets return nothing: their events are canonical provider rows
    /// read through `active_provider_analysis_data`. Only pre-provider projects
    /// reach the whole-match read here, and those are the small CSV datasets
    /// this windowing work exists to stop loading for native matches.
    pub fn legacy_event_frames(
        &self,
        project_id: &str,
    ) -> AppResult<Vec<crate::models::TrackingFrame>> {
        if self.active_provider_dataset_id(project_id)?.is_some() {
            return Ok(Vec::new());
        }
        self.with_conn(|conn| {
            let mut statement = conn
                .prepare(
                    "SELECT frame_id FROM frames_metadata
                      WHERE project_id = ? AND attributes IS NOT NULL
                        AND attributes NOT IN ('', '{}')",
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            let event_frames = statement
                .query_map([project_id], |row| row.get::<_, i32>(0))
                .map_err(|error| AppError::Database(error.to_string()))?
                .collect::<Result<std::collections::HashSet<_>, _>>()
                .map_err(|error| AppError::Database(error.to_string()))?;
            if event_frames.is_empty() {
                return Ok(Vec::new());
            }
            let frames = collect_tracking_frames(conn, project_id, None, None)?;
            Ok(frames
                .into_iter()
                .filter(|frame| event_frames.contains(&frame.frame_id))
                .collect())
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
        let active_dataset = self.active_provider_dataset_id(project_id)?;
        // Team labels come from the two-row teams table when there is one;
        // scanning every tracking row for distinct sides costs 250 ms on a
        // 25 Hz match and answers the same question.
        let team_labels = match active_dataset.as_deref() {
            Some(dataset_id) => self.with_conn(|conn| {
                let mut statement = conn
                    .prepare(
                        "SELECT DISTINCT COALESCE(NULLIF(side, ''), team_id)
                           FROM provider_teams
                          WHERE project_id = ? AND dataset_id = ?
                          ORDER BY 1",
                    )
                    .map_err(|error| AppError::Database(error.to_string()))?;
                let labels = statement
                    .query_map(duckdb::params![project_id, dataset_id], |row| {
                        row.get::<_, String>(0)
                    })
                    .map_err(|error| AppError::Database(error.to_string()))?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|error| AppError::Database(error.to_string()))?;
                Ok(labels)
            })?,
            None => Vec::new(),
        };
        let team_labels = if team_labels.is_empty() {
            self.tracked_players(project_id)?
                .into_iter()
                .map(|player| player.team_id)
                .collect()
        } else {
            team_labels
        };
        let is_home = |team_id: &str| {
            let normalized = team_id.to_lowercase();
            normalized.contains("home") || team_id == "0"
        };
        let home_team = team_labels.iter().find(|team_id| is_home(team_id)).cloned();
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
            let active_dataset = active_dataset.as_deref();
            let resolve = |team_id: &str, deepest_is_lowest_x: bool| -> AppResult<_> {
                let order = if deepest_is_lowest_x { "ASC" } else { "DESC" };
                let sql = match active_dataset {
                    Some(_) => format!(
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
                    ),
                    None => format!(
                        "WITH extremes AS (
                             SELECT frame_id, player_id,
                                    ROW_NUMBER() OVER (
                                        PARTITION BY frame_id ORDER BY x {order}, player_id
                                    ) AS rank
                               FROM tracking_frames
                              WHERE project_id = ? AND COALESCE(source, 'csv') = 'csv'
                                AND COALESCE(team_id, 'Unknown') = ?
                                AND frame_id % ? = 0
                         )
                         SELECT player_id FROM extremes WHERE rank = 1
                          GROUP BY player_id ORDER BY COUNT(*) DESC, player_id LIMIT 1"
                    ),
                };
                let mut params = dataset_params(&project_id, &active_dataset);
                params.push(&team_id);
                params.push(&sample_step);
                let mut statement = conn
                    .prepare(sql.as_str())
                    .map_err(|error| AppError::Database(error.to_string()))?;
                Ok(statement
                    .query_row(params.as_slice(), |row| row.get::<_, String>(0))
                    .ok())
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

fn frame_source(active_dataset: Option<&str>) -> (&'static str, &'static str) {
    match active_dataset {
        Some(_) => (
            "provider_frame_metadata",
            "project_id = ? AND dataset_id = ?",
        ),
        None => ("tracking_frames", "project_id = ?"),
    }
}

/// Borrowing the caller's bindings keeps the parameter list allocation-free;
/// `&&str` is what DuckDB's `ToSql` object safety needs here.
fn dataset_params<'a>(
    project_id: &'a &'a str,
    active_dataset: &'a Option<&'a str>,
) -> Vec<&'a dyn duckdb::ToSql> {
    match active_dataset {
        Some(dataset_id) => vec![project_id, dataset_id],
        None => vec![project_id],
    }
}

fn tracking_extent(
    conn: &Connection,
    project_id: &str,
    active_dataset: Option<&str>,
) -> AppResult<Option<crate::models::TrackingExtent>> {
    let (table, filter) = frame_source(active_dataset);
    let count_expression = match active_dataset {
        Some(_) => "COUNT(*)",
        None => "COUNT(DISTINCT frame_id)",
    };
    let (start_ms, end_ms, frame_count): (Option<i64>, Option<i64>, i64) = conn
        .query_row(
            &format!(
                "SELECT MIN(timestamp_ms), MAX(timestamp_ms), {count_expression}
                   FROM {table} WHERE {filter}"
            ),
            dataset_params(&project_id, &active_dataset).as_slice(),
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
    active_dataset: Option<&str>,
    start_ms: i64,
    end_ms: i64,
) -> AppResult<Option<WindowBounds>> {
    let (table, filter) = frame_source(active_dataset);
    let mut params = dataset_params(&project_id, &active_dataset);
    params.push(&start_ms);
    let previous: Option<i64> = conn
        .query_row(
            &format!(
                "SELECT MAX(timestamp_ms) FROM {table}
                  WHERE {filter} AND timestamp_ms < ?"
            ),
            params.as_slice(),
            |row| row.get(0),
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    let mut params = dataset_params(&project_id, &active_dataset);
    params.push(&end_ms);
    let next: Option<i64> = conn
        .query_row(
            &format!(
                "SELECT MIN(timestamp_ms) FROM {table}
                  WHERE {filter} AND timestamp_ms > ?"
            ),
            params.as_slice(),
            |row| row.get(0),
        )
        .map_err(|error| AppError::Database(error.to_string()))?;

    let widened_start = previous.unwrap_or(start_ms).min(start_ms);
    let widened_end = next.unwrap_or(end_ms).max(end_ms);
    let mut params = dataset_params(&project_id, &active_dataset);
    params.push(&widened_start);
    params.push(&widened_end);
    let (min_frame_id, max_frame_id): (Option<i64>, Option<i64>) = conn
        .query_row(
            &format!(
                "SELECT MIN(frame_id), MAX(frame_id) FROM {table}
                  WHERE {filter} AND timestamp_ms BETWEEN ? AND ?"
            ),
            params.as_slice(),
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

/// Shared frame assembler. The whole-match read and the windowed read differ
/// only by `bounds`, so both produce byte-identical frames for a timestamp.
fn collect_tracking_frames(
    conn: &Connection,
    project_id: &str,
    active_dataset: Option<&str>,
    bounds: Option<WindowBounds>,
) -> AppResult<Vec<crate::models::TrackingFrame>> {
    let tactical_scale = active_dataset
        .map(|dataset_id| active_provider_tactical_scale(conn, project_id, dataset_id))
        .transpose()?
        .unwrap_or((1.0, 1.0));

    // 1. Fetch imported provider players only. COALESCE protects legacy
    // CSV rows whose team_id is missing.
    let (player_sql, native) = if active_dataset.is_some() {
        (
            format!(
                r#"
                SELECT tracking.frame_id, tracking.timestamp_ms,
                       tracking.player_id,
                       COALESCE(NULLIF(team.side, ''), tracking.team_id) AS team_side,
                       tracking.x, tracking.y,
                       'provider' AS source
                FROM provider_tracking_frames AS tracking
                LEFT JOIN provider_teams AS team
                  ON team.project_id = tracking.project_id
                 AND team.dataset_id = tracking.dataset_id
                 AND team.team_id = tracking.team_id
                WHERE tracking.project_id = ? AND tracking.dataset_id = ?{}
                ORDER BY tracking.frame_id
                "#,
                if bounds.is_some() {
                    " AND tracking.timestamp_ms BETWEEN ? AND ?"
                } else {
                    ""
                }
            ),
            true,
        )
    } else {
        (
            format!(
                r#"
                SELECT frame_id, timestamp_ms, player_id,
                       COALESCE(team_id, 'Unknown') AS team_id, x, y
                       , COALESCE(source, 'csv') AS source
                FROM tracking_frames
                WHERE project_id = ?
                  AND COALESCE(source, 'csv') = 'csv'{}
                ORDER BY frame_id
                "#,
                if bounds.is_some() {
                    " AND timestamp_ms BETWEEN ? AND ?"
                } else {
                    ""
                }
            ),
            false,
        )
    };
    let player_sql = player_sql.as_str();
    let mut player_stmt = conn
        .prepare(player_sql)
        .map_err(|e| AppError::Database(e.to_string()))?;

    // Temporary storage: FrameID -> (Timestamp, Players)
    use std::collections::HashMap;
    let mut frames_map: HashMap<i32, (i64, Vec<crate::models::PlayerPosition>, String)> =
        HashMap::new();

    let mut params = dataset_params(&project_id, &active_dataset);
    if let Some(bounds) = bounds.as_ref() {
        params.push(&bounds.start_ms);
        params.push(&bounds.end_ms);
    }
    {
        let player_iter = player_stmt
            .query_map(params.as_slice(), |row| {
                let frame_id: i32 = row.get(0)?;
                let timestamp_ms: i64 = row.get(1)?;
                let (x, y) = project_tactical_coordinate(row.get(4)?, row.get(5)?, tactical_scale);
                let p = crate::models::PlayerPosition {
                    player_id: row.get(2)?,
                    team_id: row.get(3)?,
                    x,
                    y,
                };
                let source: String = row.get(6)?;
                Ok((frame_id, timestamp_ms, p, source))
            })
            .map_err(|e| AppError::Database(e.to_string()))?;

        for res in player_iter {
            let (fid, ts, p, source) = res.map_err(|e| AppError::Database(e.to_string()))?;
            let entry = frames_map.entry(fid).or_insert((ts, Vec::new(), source));
            // Ensure timestamp helps correctness if partial data
            entry.0 = ts;
            entry.1.push(p);
        }
    }

    // 2. Fetch the balls for the same frames. Ball rows are keyed by frame id
    // only, so the window filters on the resolved frame-id span.
    let ball_sql = if native {
        format!(
            r#"
            SELECT frame_id, x, y, z
            FROM provider_ball_positions
            WHERE project_id = ? AND dataset_id = ?{}
            "#,
            if bounds.is_some() {
                " AND frame_id BETWEEN ? AND ?"
            } else {
                ""
            }
        )
    } else {
        format!(
            r#"
            SELECT frame_id, x, y, z
            FROM ball_positions
            WHERE project_id = ?{}
            "#,
            if bounds.is_some() {
                " AND frame_id BETWEEN ? AND ?"
            } else {
                ""
            }
        )
    };
    let mut ball_stmt = conn
        .prepare(ball_sql.as_str())
        .map_err(|e| AppError::Database(e.to_string()))?;

    let mut balls_map: HashMap<i32, crate::models::BallPosition> = HashMap::new();

    let mut ball_params = dataset_params(&project_id, &active_dataset);
    if let Some(bounds) = bounds.as_ref() {
        ball_params.push(&bounds.min_frame_id);
        ball_params.push(&bounds.max_frame_id);
    }
    {
        let ball_iter = ball_stmt
            .query_map(ball_params.as_slice(), |row| {
                let (x, y) = project_tactical_coordinate(row.get(1)?, row.get(2)?, tactical_scale);
                Ok((
                    row.get::<_, i32>(0)?,
                    crate::models::BallPosition {
                        x,
                        y,
                        z: row.get(3).ok(),
                    },
                ))
            })
            .map_err(|e| AppError::Database(e.to_string()))?;

        for res in ball_iter {
            let (fid, ball) = res.map_err(|e| AppError::Database(e.to_string()))?;
            balls_map.insert(fid, ball);
        }
    }

    // 3. Fetch the per-frame attributes for the same span.
    let mut attr_map: HashMap<i32, HashMap<String, String>> = HashMap::new();
    if active_dataset.is_some() {
        let attr_sql = format!(
            "SELECT frame_id, timestamp_ms, period_id, period_time_ms,
                    ball_status, ball_possession
               FROM provider_frame_metadata
              WHERE project_id = ? AND dataset_id = ?{}",
            if bounds.is_some() {
                " AND timestamp_ms BETWEEN ? AND ?"
            } else {
                ""
            }
        );
        let mut attr_stmt = conn
            .prepare(attr_sql.as_str())
            .map_err(|e| AppError::Database(e.to_string()))?;
        let mut attr_params = dataset_params(&project_id, &active_dataset);
        if let Some(bounds) = bounds.as_ref() {
            attr_params.push(&bounds.start_ms);
            attr_params.push(&bounds.end_ms);
        }
        let attr_iter = attr_stmt
            .query_map(attr_params.as_slice(), |row| {
                Ok((
                    row.get::<_, i32>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i32>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                ))
            })
            .map_err(|e| AppError::Database(e.to_string()))?;
        for result in attr_iter {
            let (frame_id, timestamp_ms, period_id, period_time_ms, ball_status, ball_possession) =
                result.map_err(|e| AppError::Database(e.to_string()))?;
            frames_map.entry(frame_id).or_insert((
                timestamp_ms,
                Vec::new(),
                "provider".to_string(),
            ));
            let mut attributes = HashMap::from([
                ("period_id".to_string(), period_id.to_string()),
                ("period_time_ms".to_string(), period_time_ms.to_string()),
            ]);
            if let Some(value) = ball_status {
                attributes.insert("ball_status".to_string(), value);
            }
            if let Some(value) = ball_possession {
                attributes.insert("ball_possession".to_string(), value);
            }
            attr_map.insert(frame_id, attributes);
        }
    } else {
        let attr_sql = format!(
            "SELECT frame_id, attributes
               FROM frames_metadata
              WHERE project_id = ?{}",
            if bounds.is_some() {
                " AND frame_id BETWEEN ? AND ?"
            } else {
                ""
            }
        );
        let mut attr_stmt = conn
            .prepare(attr_sql.as_str())
            .map_err(|e| AppError::Database(e.to_string()))?;
        let mut attr_params = dataset_params(&project_id, &active_dataset);
        if let Some(bounds) = bounds.as_ref() {
            attr_params.push(&bounds.min_frame_id);
            attr_params.push(&bounds.max_frame_id);
        }
        let attr_iter = attr_stmt
            .query_map(attr_params.as_slice(), |row| {
                Ok((row.get::<_, i32>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| AppError::Database(e.to_string()))?;
        for result in attr_iter {
            let (frame_id, json) = result.map_err(|e| AppError::Database(e.to_string()))?;
            if let Ok(attributes) = serde_json::from_str(&json) {
                attr_map.insert(frame_id, attributes);
            }
        }
    }

    // 4. Assemble Frames
    // Convert map to vec and sort
    let mut frames: Vec<crate::models::TrackingFrame> = frames_map
        .into_iter()
        .map(|(fid, (ts, players, source))| {
            let mut attributes = attr_map.remove(&fid).unwrap_or_default();
            attributes.insert("source".to_string(), source);
            if native {
                attributes.insert(
                    "coordinate_space".to_string(),
                    TACTICAL_COORDINATE_SPACE.to_string(),
                );
            }
            crate::models::TrackingFrame {
                frame_id: fid,
                timestamp: ts as f64 / 1000.0,
                players,
                ball: balls_map.remove(&fid),
                attributes,
            }
        })
        .collect();

    frames.sort_by_key(|f| f.frame_id);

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
