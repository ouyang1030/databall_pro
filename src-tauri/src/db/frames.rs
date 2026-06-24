//! DuckDB frame-lookup queries — single-frame seek and full-clip read.
//!
//!   - `get_frame_at_timestamp` — closest frame to a given second, used
//!     by the synchronization tools that overlay tracking on the video.
//!   - `get_all_tracking_frames` — bulk load for a project, used at clip
//!     open to hydrate the Pitch / heatmap / metrics caches.
//!
//! Extracted from `db/duckdb.rs` because these are the two heaviest
//! row-decoders in the file (both reassemble `TrackingFrame` from a
//! join of `tracking_frames` + `ball_positions`) and stand alone from
//! the write-path / metrics / schema concerns.

use super::duckdb::DuckDb;
use crate::error::{AppError, AppResult};

impl DuckDb {
    /// Query tracking frame at a specific timestamp (in seconds)
    /// Returns the frame closest to the given timestamp
    pub fn get_frame_at_timestamp(
        &self,
        project_id: &str,
        timestamp_sec: f64,
    ) -> AppResult<Option<crate::models::TrackingFrame>> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;

        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;

        let timestamp_ms = (timestamp_sec * 1000.0) as i64;

        // Find the closest frame_id by timestamp
        let mut stmt = conn
            .prepare(
                r#"
                SELECT frame_id, timestamp_ms, COALESCE(source, 'unknown') AS source
                FROM tracking_frames
                WHERE project_id = ?
                ORDER BY ABS(timestamp_ms - ?)
                LIMIT 1
                "#,
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

        let frame_info: Option<(i32, i64, String)> = stmt
            .query_row([&project_id as &dyn duckdb::ToSql, &timestamp_ms], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .ok();

        let Some((frame_id, actual_ts, source)) = frame_info else {
            return Ok(None);
        };

        // Get all players for this frame. COALESCE so AI-tracked rows with
        // no team classifier output yet (team_id IS NULL) don't blow up the
        // `String` -> row.get conversion. PlayerPosition.team_id is a
        // required field in the wire type, so we surface "Unknown" instead.
        let mut player_stmt = conn
            .prepare(
                r#"
                SELECT player_id, COALESCE(team_id, 'Unknown') AS team_id, x, y
                FROM tracking_frames
                WHERE project_id = ? AND frame_id = ?
                "#,
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

        let players: Vec<crate::models::PlayerPosition> = player_stmt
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
            .map_err(|e| AppError::Database(e.to_string()))?;

        // Get ball position for this frame
        let mut ball_stmt = conn
            .prepare(
                r#"
                SELECT x, y, z
                FROM ball_positions
                WHERE project_id = ? AND frame_id = ?
                "#,
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

        let ball: Option<crate::models::BallPosition> = ball_stmt
            .query_row([&project_id as &dyn duckdb::ToSql, &frame_id], |row| {
                Ok(crate::models::BallPosition {
                    x: row.get(0)?,
                    y: row.get(1)?,
                    z: row.get(2).ok(),
                })
            })
            .ok();

        // Get attributes for this frame
        let mut attr_stmt = conn
            .prepare(
                r#"
                SELECT attributes
                FROM frames_metadata
                WHERE project_id = ? AND frame_id = ?
                "#,
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

        let attributes_json: Option<String> = attr_stmt
            .query_row([&project_id as &dyn duckdb::ToSql, &frame_id], |row| {
                row.get(0)
            })
            .ok();

        let mut attributes: std::collections::HashMap<String, String> =
            if let Some(json_str) = attributes_json {
                serde_json::from_str(&json_str).unwrap_or_default()
            } else {
                std::collections::HashMap::new()
            };
        attributes.insert("source".to_string(), source);

        Ok(Some(crate::models::TrackingFrame {
            frame_id,
            timestamp: actual_ts as f64 / 1000.0,
            players,
            ball,
            attributes,
        }))
    }

    pub fn get_all_tracking_frames(
        &self,
        project_id: &str,
    ) -> AppResult<Vec<crate::models::TrackingFrame>> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;

        // 1. Fetch all Players. COALESCE for the same reason as the
        // single-frame query above: AI rows have NULL team_id until the
        // team classifier lands, but PlayerPosition.team_id is a required
        // String in the model.
        let mut player_stmt = conn
            .prepare(
                r#"
                SELECT frame_id, timestamp_ms, player_id,
                       COALESCE(team_id, 'Unknown') AS team_id, x, y
                       , COALESCE(source, 'unknown') AS source
                FROM tracking_frames
                WHERE project_id = ?
                ORDER BY frame_id
                "#,
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

        // Temporary storage: FrameID -> (Timestamp, Players)
        use std::collections::HashMap;
        let mut frames_map: HashMap<i32, (i64, Vec<crate::models::PlayerPosition>, String)> =
            HashMap::new();

        let player_iter = player_stmt
            .query_map([project_id], |row| {
                let frame_id: i32 = row.get(0)?;
                let timestamp_ms: i64 = row.get(1)?;
                let p = crate::models::PlayerPosition {
                    player_id: row.get(2)?,
                    team_id: row.get(3)?,
                    x: row.get(4)?,
                    y: row.get(5)?,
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

        // 2. Fetch all Balls
        let mut ball_stmt = conn
            .prepare(
                r#"
                SELECT frame_id, x, y, z
                FROM ball_positions
                WHERE project_id = ?
                "#,
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

        let mut balls_map: HashMap<i32, crate::models::BallPosition> = HashMap::new();

        let ball_iter = ball_stmt
            .query_map([project_id], |row| {
                Ok((
                    row.get::<_, i32>(0)?,
                    crate::models::BallPosition {
                        x: row.get(1)?,
                        y: row.get(2)?,
                        z: row.get(3).ok(),
                    },
                ))
            })
            .map_err(|e| AppError::Database(e.to_string()))?;

        for res in ball_iter {
            let (fid, ball) = res.map_err(|e| AppError::Database(e.to_string()))?;
            balls_map.insert(fid, ball);
        }

        // 3. Fetch all Attributes
        let mut attr_stmt = conn
            .prepare(
                r#"
                SELECT frame_id, attributes
                FROM frames_metadata
                WHERE project_id = ?
                "#,
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

        let mut attr_map: HashMap<i32, HashMap<String, String>> = HashMap::new();
        let attr_iter = attr_stmt
            .query_map([project_id], |row| {
                let fid: i32 = row.get(0)?;
                let json_str: String = row.get(1)?;
                Ok((fid, json_str))
            })
            .map_err(|e| AppError::Database(e.to_string()))?;

        for res in attr_iter {
            let (fid, json_str) = res.map_err(|e| AppError::Database(e.to_string()))?;
            if let Ok(attrs) = serde_json::from_str(&json_str) {
                attr_map.insert(fid, attrs);
            }
        }

        // 3. Assemble Frames
        // Convert map to vec and sort
        let mut frames: Vec<crate::models::TrackingFrame> = frames_map
            .into_iter()
            .map(|(fid, (ts, players, source))| {
                let mut attributes = attr_map.remove(&fid).unwrap_or_default();
                attributes.insert("source".to_string(), source);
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
}
