//! DuckDB AI-tracking queries — bulk inserts, smoothed-track updates,
//! checkpoint progression, source-tagged row counting.
//!
//! Extracted from `db/duckdb.rs` to keep the `tracking_frames` write
//! path next to the `ai_tracking_checkpoint` resume-state queries that
//! drive the sidecar restart logic.  Mirrors the `metrics.rs` pattern:
//! sibling `impl DuckDb { ... }` block, reads `inner` directly (which
//! is `pub(super)` on the type).

use super::duckdb::{AiTrackedFrame, AiTrackingCheckpoint, DuckDb};
use crate::error::{AppError, AppResult};
use crate::sidecar::protocol::{TrackedDetection, TrackedFrame};

/// Encode a per-video player_id so two videos in the same project can
/// produce identical `frame_id` + `track_id` pairs without colliding on
/// `tracking_frames`'s (project_id, frame_id, player_id) PK. The `::`
/// separator is fixed-width and unlikely to appear in a filename-derived
/// video_id; the same format is recognised by `clear_*_for_video` and
/// `apply_smoothed_tracks` so the round-trip stays in sync.
pub(crate) fn ai_player_id(video_id: &str, track_id: i64) -> String {
    format!("{video_id}::ai-track-{track_id}")
}

impl DuckDb {
    /// Bulk-insert AI tracker output into `tracking_frames` (Path B).
    ///
    /// `player_id` is `{video_id}::ai-track-{track_id}` so two clips in
    /// the same project don't collide on (project_id, frame_id, player_id)
    /// when both have data. `video_id` is also stored as its own column so
    /// per-video detection queries can filter cheaply. `source = 'ai-raw'`
    /// partitions this pipeline from provider CSV data.
    pub fn insert_ai_frames(
        &self,
        project_id: &str,
        video_id: &str,
        frames: &[AiTrackedFrame],
    ) -> AppResult<()> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &mut guard
            .as_mut()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;

        let mut appender = conn
            .appender("tracking_frames")
            .map_err(|e| AppError::Database(e.to_string()))?;

        for frame in frames {
            for det in frame.detections {
                // Skip untracked detections — without a stable track_id the
                // PK (project_id, frame_id, player_id) collapses to
                // "ai-track-0" for every unattributed detection in a frame,
                // triggering PRIMARY KEY collisions inside a single insert.
                // Untracked dets are also useless downstream (no continuity
                // for trajectory / heatmap / speed work).
                let Some(track_id) = det.track_id else {
                    continue;
                };
                let player_id = ai_player_id(video_id, track_id as i64);
                let team_str: Option<String> = det.team.map(|t: u8| t.to_string());
                appender
                    .append_row(duckdb::params![
                        project_id,
                        frame.frame_id as i64,
                        frame.ts_ms,
                        player_id,
                        team_str,
                        0.0_f64,     // x (meters) — populated by post-process
                        0.0_f64,     // y (meters) — populated by post-process
                        None::<f64>, // speed
                        det.bbox[0],
                        det.bbox[1],
                        det.bbox[2],
                        det.bbox[3],
                        det.cls.clone(),
                        Some(track_id),
                        det.conf as f64,
                        det.team.map(|t: u8| t as i16),
                        // F36 two-state design: rows land as 'ai-raw' first,
                        // get UPDATE'd to 'ai' after Sprint 4 smoother passes
                        // SmoothedTrackBatch back. If smoothing crashes, the
                        // raw rows stay queryable for a Re-smooth retry.
                        "ai-raw",
                        video_id,
                    ])
                    .map_err(|e| {
                        log::error!("AI appender error: {e}");
                        AppError::Database(e.to_string())
                    })?;
            }
        }
        appender
            .flush()
            .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(())
    }

    /// Row count per source partition for diagnostics and tests.
    pub fn count_tracking_frames_by_source(
        &self,
        project_id: &str,
    ) -> AppResult<Vec<(String, i64)>> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;
        let mut stmt = conn
            .prepare(
                "SELECT COALESCE(source, 'unknown'), COUNT(*) \
                 FROM tracking_frames WHERE project_id = ? \
                 GROUP BY source ORDER BY source",
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
        let rows: Result<Vec<(String, i64)>, _> = stmt
            .query_map([project_id], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|e| AppError::Database(e.to_string()))?
            .collect();
        rows.map_err(|e| AppError::Database(e.to_string()))
    }

    /// Provider-data diagnostics use explicit units so player rows are never
    /// mistaken for assembled frames. Native provider datasets are authoritative;
    /// legacy CSV tables are consulted only when no active dataset exists.
    pub fn imported_tracking_summary(&self, project_id: &str) -> AppResult<(i64, i64, i64)> {
        let active_dataset = self.active_provider_dataset_id(project_id)?;
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;

        let (player_rows, distinct_frames, ball_rows) =
            if let Some(dataset_id) = active_dataset.as_deref() {
                let (player_rows, distinct_frames) = conn
                    .query_row(
                        "SELECT COUNT(*), COUNT(DISTINCT frame_id)
                           FROM provider_tracking_frames
                          WHERE project_id = ? AND dataset_id = ?",
                        duckdb::params![project_id, dataset_id],
                        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
                    )
                    .map_err(|e| AppError::Database(e.to_string()))?;
                let ball_rows = conn
                    .query_row(
                        "SELECT COUNT(*) FROM provider_ball_positions
                          WHERE project_id = ? AND dataset_id = ?",
                        duckdb::params![project_id, dataset_id],
                        |row| row.get::<_, i64>(0),
                    )
                    .map_err(|e| AppError::Database(e.to_string()))?;
                (player_rows, distinct_frames, ball_rows)
            } else {
                let (player_rows, distinct_frames) = conn
                    .query_row(
                        "SELECT COUNT(*), COUNT(DISTINCT frame_id)
                           FROM tracking_frames
                          WHERE project_id = ?
                            AND COALESCE(source, 'csv') = 'csv'",
                        [project_id],
                        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
                    )
                    .map_err(|e| AppError::Database(e.to_string()))?;
                let ball_rows = conn
                    .query_row(
                        "SELECT COUNT(*) FROM ball_positions WHERE project_id = ?",
                        [project_id],
                        |row| row.get::<_, i64>(0),
                    )
                    .map_err(|e| AppError::Database(e.to_string()))?;
                (player_rows, distinct_frames, ball_rows)
            };

        Ok((player_rows, distinct_frames, ball_rows))
    }

    /// AI diagnostics stay grouped by clip and source; these rows are never
    /// part of the provider frame read model used by Pitch.
    pub fn ai_tracking_rows_by_video(
        &self,
        project_id: &str,
    ) -> AppResult<Vec<(String, String, i64)>> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;

        let mut stmt = conn
            .prepare(
                "SELECT COALESCE(video_id, '<unscoped>'), source, COUNT(*)
                   FROM tracking_frames
                  WHERE project_id = ? AND source IN ('ai', 'ai-raw')
                  GROUP BY video_id, source
                  ORDER BY video_id, source",
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
        stmt.query_map([project_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .map_err(|e| AppError::Database(e.to_string()))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| AppError::Database(e.to_string()))
    }

    /// Delete every AI-sourced row for one clip within a project. Called
    /// before a fresh tracking job starts on that clip so re-running
    /// overwrites instead of colliding on the (project_id, frame_id,
    /// player_id) PK. Other clips' AI data and CSV-imported rows are kept
    /// untouched — this is what makes switching back to a previously
    /// tracked clip instant.
    pub fn clear_ai_tracking_rows_for_video(
        &self,
        project_id: &str,
        video_id: &str,
    ) -> AppResult<usize> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;
        let deleted = conn
            .execute(
                "DELETE FROM tracking_frames \
                 WHERE project_id = ? AND video_id = ? AND source IN ('ai-raw', 'ai')",
                duckdb::params![project_id, video_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(deleted)
    }

    /// Cheap existence check: does this clip already have any AI tracking
    /// rows? The auto-pipeline reads this before kicking off a job so a
    /// clip switch that lands on already-tracked footage doesn't re-run
    /// the sidecar.
    pub fn has_ai_tracking_for_video(&self, project_id: &str, video_id: &str) -> AppResult<bool> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tracking_frames \
                 WHERE project_id = ? AND video_id = ? AND source IN ('ai-raw', 'ai') LIMIT 1",
                duckdb::params![project_id, video_id],
                |row| row.get(0),
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(count > 0)
    }

    /// Look up the most recent AI tracking checkpoint for a (project, video).
    /// `None` = no run has reached its first checkpoint yet (or the table
    /// was cleared).
    pub fn ai_tracking_checkpoint(
        &self,
        project_id: &str,
        video_id: &str,
    ) -> AppResult<Option<AiTrackingCheckpoint>> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;
        let mut stmt = conn
            .prepare(
                "SELECT job_id, last_frame_id, last_timestamp_ms
                   FROM ai_tracking_checkpoint
                  WHERE project_id = ? AND video_id = ?",
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
        let mut rows = stmt
            .query(duckdb::params![project_id, video_id])
            .map_err(|e| AppError::Database(e.to_string()))?;
        if let Some(row) = rows.next().map_err(|e| AppError::Database(e.to_string()))? {
            Ok(Some(AiTrackingCheckpoint {
                job_id: row.get(0).map_err(|e| AppError::Database(e.to_string()))?,
                last_frame_id: row.get(1).map_err(|e| AppError::Database(e.to_string()))?,
                last_timestamp_ms: row.get(2).map_err(|e| AppError::Database(e.to_string()))?,
            }))
        } else {
            Ok(None)
        }
    }

    /// Count existing AI tracking rows for a (project, video, source).
    /// Lets the frontend decide whether to offer Resume vs Re-smooth.
    pub fn count_ai_tracking_rows(
        &self,
        project_id: &str,
        video_id: &str,
        source: &str,
    ) -> AppResult<i64> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;
        conn.query_row(
            "SELECT COUNT(*) FROM tracking_frames \
             WHERE project_id = ? AND video_id = ? AND source = ?",
            duckdb::params![project_id, video_id, source],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|e| AppError::Database(e.to_string()))
    }

    /// Load persisted AI detection frames for one clip in the same wire shape
    /// emitted by the live sidecar stream. This lets the telestration overlay
    /// rehydrate boxes/halos when a clip was tracked in a previous session.
    pub fn get_ai_detection_frames_for_video(
        &self,
        project_id: &str,
        video_id: &str,
    ) -> AppResult<Vec<TrackedFrame>> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;

        let mut stmt = conn
            .prepare(
                "SELECT frame_id, timestamp_ms, track_id, cls,
                        bbox_u, bbox_v, bbox_w, bbox_h, conf, team
                   FROM tracking_frames
                  WHERE project_id = ?
                    AND video_id = ?
                    AND source IN ('ai', 'ai-raw')
                    AND track_id IS NOT NULL
                    AND cls IS NOT NULL
                    AND bbox_u IS NOT NULL
                    AND bbox_v IS NOT NULL
                    AND bbox_w IS NOT NULL
                    AND bbox_h IS NOT NULL
                  ORDER BY frame_id, track_id",
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

        let rows = stmt
            .query_map(duckdb::params![project_id, video_id], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, f64>(4)?,
                    row.get::<_, f64>(5)?,
                    row.get::<_, f64>(6)?,
                    row.get::<_, f64>(7)?,
                    row.get::<_, Option<f64>>(8)?,
                    row.get::<_, Option<i16>>(9)?,
                ))
            })
            .map_err(|e| AppError::Database(e.to_string()))?;

        let mut frames = Vec::<TrackedFrame>::new();
        let mut current_frame_id: Option<i64> = None;
        let mut current_ts_ms = 0_i64;
        let mut detections = Vec::<TrackedDetection>::new();

        for row in rows {
            let (frame_id, ts_ms, track_id, cls, u, v, w, h, conf, team) =
                row.map_err(|e| AppError::Database(e.to_string()))?;
            if current_frame_id.is_some_and(|fid| fid != frame_id) {
                frames.push(TrackedFrame {
                    frame_idx: current_frame_id.unwrap_or_default() as u64,
                    ts_ms: current_ts_ms as u64,
                    detections: std::mem::take(&mut detections),
                });
            }
            current_frame_id = Some(frame_id);
            current_ts_ms = ts_ms;
            detections.push(TrackedDetection {
                track_id: Some(track_id as u32),
                cls,
                bbox: [u, v, w, h],
                conf: conf.unwrap_or(0.0) as f32,
                team: team.map(|value| value as u8),
            });
        }

        if let Some(frame_id) = current_frame_id {
            frames.push(TrackedFrame {
                frame_idx: frame_id as u64,
                ts_ms: current_ts_ms as u64,
                detections,
            });
        }

        Ok(frames)
    }

    /// Apply Savitzky-Golay smoothing results to existing `ai-raw` rows.
    ///
    /// Per F36: the streaming pipeline writes raw rows mid-job, then this
    /// method UPDATEs them in place to `source='ai'` with the smoothed
    /// bbox values once the full sequence is available. Rows that don't
    /// match (e.g. a smoother / DB row mismatch from a partial crash) are
    /// silently left as `ai-raw` so a Re-smooth retry can finish them.
    pub fn apply_smoothed_tracks(
        &self,
        project_id: &str,
        video_id: &str,
        tracks: &[crate::sidecar::protocol::SmoothedTrack],
    ) -> AppResult<usize> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &mut guard
            .as_mut()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;
        let tx = conn
            .transaction()
            .map_err(|e| AppError::Database(e.to_string()))?;

        let mut updated_total = 0usize;
        {
            let mut stmt = tx
                .prepare(
                    "UPDATE tracking_frames
                        SET bbox_u = ?, bbox_v = ?, bbox_w = ?, bbox_h = ?, source = 'ai'
                      WHERE project_id = ?
                        AND frame_id = ?
                        AND player_id = ?
                        AND source = 'ai-raw'",
                )
                .map_err(|e| AppError::Database(e.to_string()))?;

            for track in tracks {
                let player_id = ai_player_id(video_id, track.track_id as i64);
                for point in &track.points {
                    let rows = stmt
                        .execute(duckdb::params![
                            point.bbox[0],
                            point.bbox[1],
                            point.bbox[2],
                            point.bbox[3],
                            project_id,
                            point.frame_idx as i64,
                            player_id,
                        ])
                        .map_err(|e| AppError::Database(e.to_string()))?;
                    updated_total += rows;
                }
            }
        }
        tx.commit().map_err(|e| AppError::Database(e.to_string()))?;
        Ok(updated_total)
    }

    /// Update the streaming checkpoint marker for a (project, video) pair.
    /// Called by the Rust consumer after each successful FrameBatch insert.
    pub fn update_ai_tracking_checkpoint(
        &self,
        project_id: &str,
        video_id: &str,
        job_id: &str,
        last_frame_id: i64,
        last_timestamp_ms: i64,
    ) -> AppResult<()> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;

        conn.execute(
            "INSERT INTO ai_tracking_checkpoint
                (project_id, video_id, job_id, last_frame_id, last_timestamp_ms, updated_at)
             VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
             ON CONFLICT (project_id, video_id) DO UPDATE SET
                 job_id = excluded.job_id,
                 last_frame_id = excluded.last_frame_id,
                 last_timestamp_ms = excluded.last_timestamp_ms,
                 updated_at = excluded.updated_at",
            duckdb::params![
                project_id,
                video_id,
                job_id,
                last_frame_id,
                last_timestamp_ms
            ],
        )
        .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(())
    }
}
