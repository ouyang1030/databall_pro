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
use crate::inference::tracking::tracklet::MAX_MERGE_OVERLAP_FRAMES;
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

    /// Provider-data diagnostics use explicit units so player rows are never
    /// mistaken for assembled frames.
    pub fn imported_tracking_summary(&self, project_id: &str) -> AppResult<(i64, i64, i64)> {
        let Some(dataset_id) = self.active_provider_dataset_id(project_id)? else {
            return Ok((0, 0, 0));
        };
        self.with_conn(|conn| {
            let (player_rows, distinct_frames) = conn
                .query_row(
                    "SELECT COUNT(*), COUNT(DISTINCT frame_id)
                       FROM provider_tracking_frames
                      WHERE project_id = ? AND dataset_id = ?",
                    duckdb::params![project_id, &dataset_id],
                    |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            let ball_rows = conn
                .query_row(
                    "SELECT COUNT(*) FROM provider_ball_positions
                      WHERE project_id = ? AND dataset_id = ?",
                    duckdb::params![project_id, &dataset_id],
                    |row| row.get::<_, i64>(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            Ok((player_rows, distinct_frames, ball_rows))
        })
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

    /// Highest AI track id this clip has ever been given, or 0 if none.
    ///
    /// A re-run mints its identities above this so it can never hand an old id
    /// to a new player. That matters because a telestration effect binds to a
    /// bare track id and nothing else: reusing ids made a re-track silently
    /// re-point every bound effect at whichever player the new run founded in
    /// that position. Dangling beats aliasing — an effect that resolves to
    /// nothing can be reported and re-bound, one attached to a stranger cannot
    /// even be noticed.
    ///
    /// Must be read **before** `clear_ai_tracking_rows_for_video` wipes the
    /// clip, which is why the tracking command captures it when it builds the
    /// job rather than when the first batch lands.
    pub fn highest_ai_track_id(&self, project_id: &str, video_id: &str) -> AppResult<u32> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;
        let highest: Option<i64> = conn
            .query_row(
                "SELECT MAX(track_id) FROM tracking_frames \
                 WHERE project_id = ? AND video_id = ? AND source IN ('ai', 'ai-raw')",
                duckdb::params![project_id, video_id],
                |row| row.get(0),
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(highest.unwrap_or(0).max(0) as u32)
    }

    /// Every AI track id present for a clip, ascending.
    ///
    /// The telestration editor checks its bound effects against this on load: a
    /// binding naming an id that is not here can never resolve, so the effect
    /// would simply never draw. Since [`Self::highest_ai_track_id`] stops a
    /// re-run from reusing ids, that is exactly what a binding from a previous
    /// run now looks like — and it is worth saying out loud rather than leaving
    /// the user to wonder why an effect vanished.
    pub fn ai_track_ids_for_video(&self, project_id: &str, video_id: &str) -> AppResult<Vec<u32>> {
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
                "SELECT DISTINCT track_id FROM tracking_frames \
                 WHERE project_id = ? AND video_id = ? AND source IN ('ai', 'ai-raw') \
                   AND track_id IS NOT NULL ORDER BY track_id",
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
        stmt.query_map(duckdb::params![project_id, video_id], |row| {
            row.get::<_, i64>(0)
        })
        .map_err(|e| AppError::Database(e.to_string()))?
        .map(|id| {
            id.map(|v| v.max(0) as u32)
                .map_err(|e| AppError::Database(e.to_string()))
        })
        .collect()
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
        self.get_ai_detection_frame_window(project_id, video_id, 0, i64::MAX)
    }

    /// Load one bounded timestamp range of persisted AI detections. Inclusive
    /// bounds allow adjacent frontend windows to overlap for interpolation and
    /// player trails without retaining the full clip.
    pub fn get_ai_detection_frame_window(
        &self,
        project_id: &str,
        video_id: &str,
        start_ms: i64,
        end_ms: i64,
    ) -> AppResult<Vec<TrackedFrame>> {
        if start_ms < 0 || end_ms < start_ms {
            return Err(AppError::Validation(
                "Invalid AI detection timestamp window".to_string(),
            ));
        }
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
                    AND timestamp_ms >= ?
                    AND timestamp_ms <= ?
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
            .query_map(
                duckdb::params![project_id, video_id, start_ms, end_ms],
                |row| {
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
                },
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

        let mut frames = Vec::<TrackedFrame>::new();
        let mut current_frame_id: Option<i64> = None;
        let mut current_ts_ms = 0_i64;
        let mut detections = Vec::<TrackedDetection>::new();

        for row in rows {
            let (frame_id, ts_ms, track_id, cls, u, v, w, h, conf, team) =
                row.map_err(|e| AppError::Database(e.to_string()))?;
            if current_frame_id.is_some_and(|fid| fid != frame_id) {
                let previous_frame_id = current_frame_id.expect("checked as Some above");
                frames.push(TrackedFrame {
                    frame_idx: previous_frame_id as u64,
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

    /// Apply Savitzky-Golay smoothing results to the persisted AI rows.
    ///
    /// Per F36: the streaming pipeline writes raw rows mid-job, then this
    /// method rewrites them to `source='ai'` with the smoothed bbox values
    /// once the full sequence is available.
    ///
    /// **The smoother emits more points than it was given.**
    /// `smoother::interpolate_tracks` bridges each gap a track left behind —
    /// the frames where it was occluded, or where the tracker abstained rather
    /// than guess between two candidates — and those frames have *no* `ai-raw`
    /// row to update, because no detection was ever persisted for them. An
    /// UPDATE-only pass therefore matched nothing on exactly the points the
    /// interpolator exists to produce, and dropped them silently.
    ///
    /// That is not a cosmetic loss. The abstention bound in
    /// `byte_track::MAX_CONSECUTIVE_ABSTAIN` is justified entirely by the gap
    /// staying "invisible downstream" because the interpolator repairs it, and
    /// the telestration overlay binds an effect to a track by looking that
    /// track up per frame (`trackAnchor::feetOfTrack`) — a missing row hides
    /// the effect. Dropping the bridge made a bound spotlight blink out every
    /// time two players converged, which is the moment it matters most.
    ///
    /// So a point with no row is INSERTed as `source='ai'`.
    ///
    /// `merges` maps `old_track_id → surviving_track_id` for the identities the
    /// offline tracklet association rejoined, and is applied **first, in this
    /// same transaction**. Both are required:
    ///
    /// * *First*, because `tracks` already carries the surviving ids. Re-keying
    ///   afterwards would leave the UPDATE below matching nothing on the merged
    ///   fragment's frames, so it would INSERT the span a second time.
    /// * *Same transaction*, because a partial application is worse than
    ///   neither: re-keyed rows without smoothing are fine, and smoothing
    ///   without re-keying writes the same player twice under two identities.
    ///   On any error the whole batch rolls back and the rows stay `ai-raw`,
    ///   which Re-smooth can retry.
    ///
    /// Returns `(re_keyed, dropped_duplicates, updated, inserted)`, where
    /// `dropped_duplicates` counts rows a merge across a short overlap removed
    /// — two boxes the detector emitted for one player on one frame, of which
    /// the key can hold only one.
    pub fn apply_smoothed_tracks(
        &self,
        project_id: &str,
        video_id: &str,
        merges: &[(u32, u32)],
        tracks: &[crate::sidecar::protocol::SmoothedTrack],
    ) -> AppResult<(usize, usize, usize, usize)> {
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

        let (re_keyed, dropped) = apply_track_id_mapping(&tx, project_id, video_id, merges)?;
        let (mut updated_total, mut inserted_total) = (0usize, 0usize);
        {
            // Both `ai-raw` (the normal path) and `ai` (a Re-smooth over an
            // already-smoothed clip) are rewritten. Restricting this to
            // `ai-raw` made Re-smooth a silent no-op: the UPDATE matched
            // nothing, and the INSERT below then hit `ON CONFLICT DO NOTHING`,
            // so neither counter moved and the log reported success.
            let mut update = tx
                .prepare(
                    "UPDATE tracking_frames
                        SET bbox_u = ?, bbox_v = ?, bbox_w = ?, bbox_h = ?, source = 'ai'
                      WHERE project_id = ?
                        AND frame_id = ?
                        AND player_id = ?
                        AND source IN ('ai-raw', 'ai')",
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            // Bridge rows for the frames the track was missing from. `ON
            // CONFLICT DO NOTHING` is belt-and-braces now that the UPDATE
            // covers both AI states — nothing should reach it — but a
            // primary-key violation mid-transaction is a bad way to discover
            // otherwise. x/y stay 0.0, the same placeholder the raw insert
            // uses; field coordinates are a post-process concern.
            let mut insert = tx
                .prepare(
                    "INSERT INTO tracking_frames
                        (project_id, frame_id, timestamp_ms, player_id, team_id,
                         x, y, speed, bbox_u, bbox_v, bbox_w, bbox_h,
                         cls, track_id, conf, team, source, video_id)
                     VALUES (?, ?, ?, ?, ?, 0.0, 0.0, NULL, ?, ?, ?, ?,
                             ?, ?, ?, ?, 'ai', ?)
                     ON CONFLICT DO NOTHING",
                )
                .map_err(|e| AppError::Database(e.to_string()))?;

            for track in tracks {
                let player_id = ai_player_id(video_id, track.track_id as i64);
                for point in &track.points {
                    let rows = update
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
                    if rows > 0 {
                        updated_total += rows;
                        continue;
                    }
                    inserted_total += insert
                        .execute(duckdb::params![
                            project_id,
                            point.frame_idx as i64,
                            point.ts_ms as i64,
                            player_id,
                            point.team.map(|t: u8| t.to_string()),
                            point.bbox[0],
                            point.bbox[1],
                            point.bbox[2],
                            point.bbox[3],
                            point.cls.clone(),
                            Some(track.track_id),
                            point.conf as f64,
                            point.team.map(|t: u8| t as i16),
                            video_id,
                        ])
                        .map_err(|e| AppError::Database(e.to_string()))?;
                }
            }
        }
        tx.commit().map_err(|e| AppError::Database(e.to_string()))?;
        Ok((re_keyed, dropped, updated_total, inserted_total))
    }
}

/// Rewrite persisted rows onto the identities offline association merged, in a
/// caller-supplied transaction.
///
/// Rows are written while the job runs, under the ids the online tracker
/// assigned, so a merge decided after the clip finishes has to be applied to
/// rows that already exist. `merges` maps an old track id to the surviving one.
///
/// Takes the transaction rather than opening one so it can share
/// [`DuckDb::apply_smoothed_tracks`]'s: the smoothed points already carry the
/// surviving ids, so re-keying and smoothing are two halves of one state change
/// and must commit or roll back together.
///
/// **Primary-key safety is a property of the merge rule, so it is checked
/// rather than assumed.** `(project_id, frame_id, player_id)` is the key, and
/// `tracklet::can_merge` admits at most
/// [`MAX_MERGE_OVERLAP_FRAMES`](crate::inference::tracking::tracklet::MAX_MERGE_OVERLAP_FRAMES)
/// of overlap, and only between fragments that are coincident in field space —
/// the signature of the detector emitting two boxes for one player. Those few
/// frames arrive with a row under each identity, and exactly one of them can
/// survive the key.
///
/// So a collision inside the tolerance deletes the *old* identity's row, which
/// is the duplicate: the surviving identity's row is already correctly keyed,
/// and the two describe the same player a pixel or so apart. A collision
/// *beyond* the tolerance is not a duplicate detection — it is two different
/// people, and merging them would be a defect in the gate a module away. That
/// stays a named error rather than a constraint violation with no context, and
/// rolls the whole batch back.
///
/// Returns rows re-keyed; `deleted` duplicates are reported separately by the
/// caller so a merge can never quietly lose data it did not intend to.
fn apply_track_id_mapping(
    tx: &duckdb::Transaction<'_>,
    project_id: &str,
    video_id: &str,
    merges: &[(u32, u32)],
) -> AppResult<(usize, usize)> {
    if merges.is_empty() {
        return Ok((0, 0));
    }
    let (mut updated, mut deleted) = (0usize, 0usize);
    {
        // Would any frame end up holding two rows under one identity?
        let mut collision = tx
            .prepare(
                "SELECT COUNT(*) FROM tracking_frames a
                      JOIN tracking_frames b
                        ON a.project_id = b.project_id
                       AND a.frame_id = b.frame_id
                     WHERE a.project_id = ?
                       AND a.video_id = ?
                       AND b.video_id = ?
                       AND a.player_id = ?
                       AND b.player_id = ?",
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
        // Drop the duplicate row on exactly the colliding frames.
        let mut drop_duplicates = tx
            .prepare(
                "DELETE FROM tracking_frames
                      WHERE project_id = ? AND video_id = ? AND player_id = ?
                        AND frame_id IN (
                            SELECT frame_id FROM tracking_frames
                             WHERE project_id = ? AND video_id = ? AND player_id = ?
                        )",
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
        let mut update = tx
            .prepare(
                "UPDATE tracking_frames
                        SET track_id = ?, player_id = ?
                      WHERE project_id = ? AND video_id = ? AND player_id = ?",
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

        for &(old_id, new_id) in merges {
            let old_player = ai_player_id(video_id, old_id as i64);
            let new_player = ai_player_id(video_id, new_id as i64);
            let overlap: i64 = collision
                .query_row(
                    duckdb::params![project_id, video_id, video_id, &old_player, &new_player],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            if overlap as u64 > MAX_MERGE_OVERLAP_FRAMES {
                return Err(AppError::Database(format!(
                    "refusing to merge track {old_id} into {new_id}: they share \
                     {overlap} frame(s), more than the {MAX_MERGE_OVERLAP_FRAMES} \
                     a duplicate detection can explain, so this is two different \
                     players rather than one player detected twice. See \
                     tracklet::can_merge."
                )));
            }
            if overlap > 0 {
                deleted += drop_duplicates
                    .execute(duckdb::params![
                        project_id,
                        video_id,
                        &old_player,
                        project_id,
                        video_id,
                        &new_player
                    ])
                    .map_err(|e| AppError::Database(e.to_string()))?;
            }
            updated += update
                .execute(duckdb::params![
                    new_id,
                    &new_player,
                    project_id,
                    video_id,
                    &old_player
                ])
                .map_err(|e| AppError::Database(e.to_string()))?;
        }
    }
    Ok((updated, deleted))
}

impl DuckDb {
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
