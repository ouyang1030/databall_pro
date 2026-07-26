//! DuckDB database for tracking data
//!
//! Optimized for analytical queries over large tracking datasets.
//! Columnar storage enables fast aggregations and frame lookups.

use crate::error::{AppError, AppResult};
use crate::sidecar::protocol::{TrackedDetection, TrackedFrame};
use duckdb::{Config, Connection};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Snapshot of the streaming checkpoint marker. Surfaced to the frontend
/// via the `get_ai_tracking_checkpoint` command so the UI can offer Resume
/// when a previous job left ai-raw rows behind.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AiTrackingCheckpoint {
    pub job_id: String,
    pub last_frame_id: i64,
    pub last_timestamp_ms: i64,
}

/// Lightweight shape used by `insert_ai_frames`. Built from the protocol's
/// `TrackedFrame` so the consumer can hand frames straight to the DB layer
/// without re-mapping.
pub struct AiTrackedFrame<'a> {
    pub frame_id: u64,
    pub ts_ms: i64,
    pub detections: &'a [TrackedDetection],
}

impl<'a> From<&'a TrackedFrame> for AiTrackedFrame<'a> {
    fn from(value: &'a TrackedFrame) -> Self {
        AiTrackedFrame {
            frame_id: value.frame_idx,
            ts_ms: value.ts_ms as i64,
            detections: &value.detections,
        }
    }
}

/// Timeout for DuckDB connection attempts (seconds).
/// DuckDB can hang indefinitely when stale WAL/lock files exist from a crashed session.
const CONNECT_TIMEOUT_SECS: u64 = 8;

/// Tracks the currently open database alongside its path, so `connect`
/// can short-circuit when asked to reopen the same file (which on Windows
/// would otherwise hit a self-collision on the file lock — see `connect`).
pub(super) struct ConnState {
    pub(super) path: PathBuf,
    pub(super) conn: Connection,
}

/// DuckDB database wrapper for tracking data
pub struct DuckDb {
    // `pub(super)` so sibling modules under `db/` (e.g. metrics.rs) can
    // extend the type with their own `impl DuckDb { ... }` blocks
    // without re-routing every query through `with_conn`.
    pub(super) inner: Mutex<Option<ConnState>>,
}

impl Default for DuckDb {
    fn default() -> Self {
        Self {
            inner: Mutex::new(None),
        }
    }
}

impl DuckDb {
    /// Create a new, uninitialized DuckDB wrapper
    pub fn new() -> Self {
        Self::default()
    }

    /// Explicitly close the database connection for clean shutdown
    pub fn close(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            let _ = guard.take();
        }
    }

    /// Remove stale WAL and lock files left behind by a *previous* session
    /// that crashed without checkpointing. DuckDB's `open_with_flags` then
    /// hangs while trying to recover the WAL — clearing the file lets the
    /// next attempt start clean.
    ///
    /// Note: this only helps when the holding process is already gone. If
    /// the same process has a hung connect thread still mmap'ing the WAL
    /// (e.g. the previous `try_connect` timed out and we're now retrying),
    /// `remove_file` on Windows will fail with `ERROR_SHARING_VIOLATION`
    /// because the OS won't unlink files with open handles. The retry
    /// `try_connect` will then time out again and surface a clear error.
    fn cleanup_stale_files(path: &Path) {
        for ext in &["wal", "tmp"] {
            let stale = path.with_extension(format!("duckdb.{ext}"));
            if stale.exists() {
                log::warn!("Removing stale DuckDB file: {:?}", stale);
                if let Err(e) = std::fs::remove_file(&stale) {
                    log::error!("Failed to remove {:?}: {}", stale, e);
                }
            }
        }
    }

    /// Try to open DuckDB with a timeout to prevent the app from hanging
    /// when the file is locked by a stale WAL or another process.
    ///
    /// The connection runs on a worker thread so the main thread can bail
    /// out after `CONNECT_TIMEOUT_SECS`. We distinguish three outcomes via
    /// a oneshot channel:
    ///   - worker sent `()` → success path; `join` returns the connection
    ///   - channel `Disconnected` → worker returned early with an error;
    ///     `join` returns the real error so we don't mislabel it as a timeout
    ///   - `Timeout` → worker is genuinely stuck; we leak the thread and
    ///     return a stale-lock-flavoured error
    fn try_connect(path: &Path) -> AppResult<Connection> {
        use std::sync::mpsc::RecvTimeoutError;

        let path_buf = path.to_path_buf();
        let (tx, rx) = std::sync::mpsc::channel();

        let handle = std::thread::spawn(move || {
            let config = Config::default()
                .enable_autoload_extension(false)
                .map_err(|e| AppError::Database(e.to_string()))?;
            let conn = Connection::open_with_flags(&path_buf, config)
                .map_err(|e| AppError::Database(e.to_string()))?;
            // Signal success BEFORE returning — the main thread waits on this.
            let _ = tx.send(());
            Ok(conn)
        });

        match rx.recv_timeout(std::time::Duration::from_secs(CONNECT_TIMEOUT_SECS)) {
            // Worker reported success; join collects the Connection.
            Ok(()) => handle
                .join()
                .map_err(|_| AppError::Database("DuckDB connection thread panicked".into()))?,
            // Worker exited early without sending — channel dropped on Err
            // path. Surface the real error from the worker rather than
            // blaming a stale lock, otherwise users get misleading guidance
            // when the failure is e.g. permission-denied or corrupt schema.
            Err(RecvTimeoutError::Disconnected) => handle
                .join()
                .map_err(|_| AppError::Database("DuckDB connection thread panicked".into()))?,
            // Real timeout — worker is wedged. Leak it (cleaned up on
            // process exit) and report a hint about stale locks.
            Err(RecvTimeoutError::Timeout) => Err(AppError::Database(format!(
                "DuckDB connection timed out after {}s (possible stale lock at {:?})",
                CONNECT_TIMEOUT_SECS, path
            ))),
        }
    }

    /// Open a DuckDB connection at `path`, replacing any existing connection
    /// to a different path. If the singleton is already connected to the same
    /// path, this is a no-op — that's the common case when a child window
    /// (e.g. Code Window) calls `open_project` for the project the main
    /// window already opened. Reopening would otherwise self-collide on the
    /// Windows file lock (the existing connection holds the lock; the new
    /// `Connection::open_with_flags` then fails with
    /// "File is already open in <our_exe>.exe (PID …)").
    ///
    /// On a true path change, the old connection is dropped first so its
    /// file handles are released before the new attempt. If the initial
    /// connection times out (e.g. stale WAL from a crash), cleans up the
    /// WAL files and retries once.
    pub fn connect(&self, path: impl AsRef<Path>) -> AppResult<()> {
        let path = path.as_ref();

        // Hold the lock for the entire connect sequence. Releasing between
        // drop-old and store-new used to leave a window where a concurrent
        // `with_conn` call would see `None` and surface "Database not
        // initialized" mid-swap. With_conn calls block here until the new
        // connection is in place — that's the right behaviour: queries
        // shouldn't run against an in-flight reconnect.
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;

        // Fast path: already connected to this exact path → reuse.
        // Tauri State is process-wide, so once main window opens a project
        // every other window (Code Window, Quick Pane, …) sees the same
        // singleton. Asking it to reopen the same database doesn't help
        // anyone and on Windows actively breaks because the live connection
        // holds the file lock against itself.
        if let Some(state) = guard.as_ref() {
            if state.path == path {
                log::debug!("DuckDB already connected to {:?}, reusing", path);
                return Ok(());
            }
        }

        // Different path (or no connection yet): drop any existing
        // connection so its WAL/lock handles release before we open the
        // new one. The lock is still held — the concurrent reader
        // contract is preserved.
        let _ = guard.take();

        // First attempt
        let conn = match Self::try_connect(path) {
            Ok(conn) => conn,
            Err(e) => {
                log::warn!("DuckDB first connect attempt failed: {e}");
                log::info!("Cleaning stale DuckDB files and retrying...");
                Self::cleanup_stale_files(path);

                // Retry after cleanup
                Self::try_connect(path).map_err(|retry_err| {
                    AppError::Database(format!(
                        "DuckDB connection failed after cleanup: {retry_err}. \
                         Try deleting {path:?}.wal manually and restart the app."
                    ))
                })?
            }
        };

        *guard = Some(ConnState {
            path: path.to_path_buf(),
            conn,
        });
        Ok(())
    }

    /// Helper to access connection safely
    pub fn with_conn<F, T>(&self, f: F) -> AppResult<T>
    where
        F: FnOnce(&Connection) -> AppResult<T>,
    {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;

        match guard.as_ref() {
            Some(state) => f(&state.conn),
            None => Err(AppError::Database("Database not initialized".to_string())),
        }
    }

    /// Initialize the database schema for tracking data
    /// Called once per import, stores player positions for each frame
    pub fn init_schema(&self) -> AppResult<()> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;

        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;

        conn.execute_batch(
            r#"
            -- Tracking data: player positions per frame (loaded once per import)
            -- 90 min × 25fps × 22 players = ~3M rows per match
            CREATE TABLE IF NOT EXISTS tracking_frames (
                project_id VARCHAR NOT NULL,
                frame_id BIGINT NOT NULL,
                timestamp_ms BIGINT NOT NULL,
                player_id VARCHAR NOT NULL,
                team_id VARCHAR,
                x DOUBLE NOT NULL,
                y DOUBLE NOT NULL,
                speed DOUBLE,
                PRIMARY KEY (project_id, frame_id, player_id)
            );

            -- Ball position per frame
            CREATE TABLE IF NOT EXISTS ball_positions (
                project_id VARCHAR NOT NULL,
                frame_id BIGINT NOT NULL,
                x DOUBLE NOT NULL,
                y DOUBLE NOT NULL,
                z DOUBLE,
                PRIMARY KEY (project_id, frame_id)
            );

            -- Pre-computed team metrics per frame (for visualization)
            CREATE TABLE IF NOT EXISTS frame_metrics (
                project_id VARCHAR NOT NULL,
                frame_id BIGINT NOT NULL,
                team_id VARCHAR NOT NULL,
                centroid_x DOUBLE,
                centroid_y DOUBLE,
                spread DOUBLE,
                PRIMARY KEY (project_id, frame_id, team_id)
            );

            -- Detected data gaps (for interpolation handling)
            -- Stores detected gaps to avoid re-calculation
            CREATE TABLE IF NOT EXISTS data_gaps (
                project_id VARCHAR NOT NULL,
                start_ts DOUBLE NOT NULL,
                end_ts DOUBLE NOT NULL,
                gap_type VARCHAR NOT NULL, -- 'MINOR' or 'MACRO'
                PRIMARY KEY (project_id, start_ts)
            );

            -- Frame metadata (generic attributes like Event columns)
            -- Uses VARCHAR (not JSON) to avoid dependency on json extension in release builds
            CREATE TABLE IF NOT EXISTS frames_metadata (
                project_id VARCHAR NOT NULL,
                frame_id BIGINT NOT NULL,
                attributes VARCHAR,
                PRIMARY KEY (project_id, frame_id)
            );

            -- Native provider imports. Provider rows live behind an explicit
            -- dataset identity; video AI detections never reference these tables.
            CREATE TABLE IF NOT EXISTS provider_datasets (
                project_id VARCHAR NOT NULL,
                dataset_id VARCHAR NOT NULL,
                format VARCHAR NOT NULL,
                semantic_profile VARCHAR NOT NULL,
                match_id VARCHAR,
                frame_rate DOUBLE NOT NULL,
                archive_path VARCHAR,
                manifest_json VARCHAR NOT NULL,
                diagnostics_json VARCHAR,
                status VARCHAR NOT NULL,
                is_active BOOLEAN NOT NULL DEFAULT FALSE,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (project_id, dataset_id)
            );

            CREATE TABLE IF NOT EXISTS provider_tracking_frames (
                project_id VARCHAR NOT NULL,
                dataset_id VARCHAR NOT NULL,
                frame_id BIGINT NOT NULL,
                provider_frame_id VARCHAR NOT NULL,
                timestamp_ms BIGINT NOT NULL,
                period_id INTEGER NOT NULL,
                period_time_ms BIGINT NOT NULL,
                player_id VARCHAR NOT NULL,
                team_id VARCHAR NOT NULL,
                jersey INTEGER,
                is_goalkeeper BOOLEAN NOT NULL,
                x DOUBLE NOT NULL,
                y DOUBLE NOT NULL,
                PRIMARY KEY (project_id, dataset_id, frame_id, player_id)
            );

            CREATE TABLE IF NOT EXISTS provider_frame_metadata (
                project_id VARCHAR NOT NULL,
                dataset_id VARCHAR NOT NULL,
                frame_id BIGINT NOT NULL,
                provider_frame_id VARCHAR NOT NULL,
                timestamp_ms BIGINT NOT NULL,
                period_id INTEGER NOT NULL,
                period_time_ms BIGINT NOT NULL,
                ball_status VARCHAR,
                ball_possession VARCHAR,
                absolute_timestamp_ms BIGINT,
                is_gap_fill BOOLEAN NOT NULL DEFAULT FALSE,
                PRIMARY KEY (project_id, dataset_id, frame_id)
            );

            CREATE TABLE IF NOT EXISTS provider_teams (
                project_id VARCHAR NOT NULL,
                dataset_id VARCHAR NOT NULL,
                team_id VARCHAR NOT NULL,
                side VARCHAR NOT NULL,
                name VARCHAR,
                PRIMARY KEY (project_id, dataset_id, team_id)
            );

            CREATE TABLE IF NOT EXISTS provider_players (
                project_id VARCHAR NOT NULL,
                dataset_id VARCHAR NOT NULL,
                player_id VARCHAR NOT NULL,
                team_id VARCHAR NOT NULL,
                side VARCHAR NOT NULL,
                name VARCHAR,
                jersey INTEGER,
                is_goalkeeper BOOLEAN NOT NULL,
                PRIMARY KEY (project_id, dataset_id, player_id)
            );

            CREATE TABLE IF NOT EXISTS provider_periods (
                project_id VARCHAR NOT NULL,
                dataset_id VARCHAR NOT NULL,
                period_id INTEGER NOT NULL,
                source_period_id VARCHAR NOT NULL,
                start_frame_id BIGINT,
                end_frame_id BIGINT,
                start_provider_frame_id VARCHAR,
                end_provider_frame_id VARCHAR,
                start_period_time_ms BIGINT NOT NULL,
                end_period_time_ms BIGINT,
                start_absolute_timestamp_ms BIGINT,
                end_absolute_timestamp_ms BIGINT,
                is_playing_period BOOLEAN NOT NULL,
                provenance_json VARCHAR NOT NULL,
                PRIMARY KEY (project_id, dataset_id, period_id)
            );

            CREATE TABLE IF NOT EXISTS provider_roster_entries (
                project_id VARCHAR NOT NULL,
                dataset_id VARCHAR NOT NULL,
                roster_entry_id VARCHAR NOT NULL,
                source_system VARCHAR NOT NULL,
                source_player_id VARCHAR NOT NULL,
                canonical_player_id VARCHAR,
                team_id VARCHAR NOT NULL,
                side VARCHAR NOT NULL,
                display_name VARCHAR,
                jersey INTEGER,
                position VARCHAR,
                is_starting BOOLEAN,
                is_goalkeeper BOOLEAN NOT NULL,
                active_from_period_id INTEGER,
                active_from_ms BIGINT,
                active_to_period_id INTEGER,
                active_to_ms BIGINT,
                provenance_json VARCHAR NOT NULL,
                PRIMARY KEY (project_id, dataset_id, roster_entry_id)
            );

            CREATE TABLE IF NOT EXISTS provider_identity_links (
                project_id VARCHAR NOT NULL,
                dataset_id VARCHAR NOT NULL,
                identity_link_id VARCHAR NOT NULL,
                left_source_system VARCHAR NOT NULL,
                left_player_id VARCHAR NOT NULL,
                right_source_system VARCHAR NOT NULL,
                right_player_id VARCHAR NOT NULL,
                canonical_player_id VARCHAR,
                team_id VARCHAR,
                method VARCHAR NOT NULL,
                confidence DOUBLE,
                status VARCHAR NOT NULL,
                user_confirmed BOOLEAN NOT NULL,
                evidence_json VARCHAR NOT NULL,
                PRIMARY KEY (project_id, dataset_id, identity_link_id)
            );

            CREATE TABLE IF NOT EXISTS provider_coordinate_transforms (
                project_id VARCHAR NOT NULL,
                dataset_id VARCHAR NOT NULL,
                transform_id VARCHAR NOT NULL,
                domain VARCHAR NOT NULL,
                period_id INTEGER,
                source_system VARCHAR NOT NULL,
                source_units VARCHAR NOT NULL,
                source_origin VARCHAR NOT NULL,
                target_origin VARCHAR NOT NULL,
                pitch_length_m DOUBLE NOT NULL,
                pitch_width_m DOUBLE NOT NULL,
                source_to_canonical_json VARCHAR NOT NULL,
                canonical_to_source_json VARCHAR NOT NULL,
                orientation_policy VARCHAR NOT NULL,
                normalization_version VARCHAR NOT NULL,
                provenance_json VARCHAR NOT NULL,
                PRIMARY KEY (project_id, dataset_id, transform_id)
            );

            CREATE TABLE IF NOT EXISTS provider_ball_positions (
                project_id VARCHAR NOT NULL,
                dataset_id VARCHAR NOT NULL,
                frame_id BIGINT NOT NULL,
                x DOUBLE NOT NULL,
                y DOUBLE NOT NULL,
                z DOUBLE,
                PRIMARY KEY (project_id, dataset_id, frame_id)
            );

            CREATE TABLE IF NOT EXISTS provider_quality_reports (
                project_id VARCHAR NOT NULL,
                dataset_id VARCHAR NOT NULL,
                thresholds_version VARCHAR NOT NULL,
                synchronization_allowed BOOLEAN NOT NULL,
                report_json VARCHAR NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (project_id, dataset_id)
            );

            CREATE TABLE IF NOT EXISTS provider_raw_events (
                project_id VARCHAR NOT NULL,
                dataset_id VARCHAR NOT NULL,
                source_event_id VARCHAR NOT NULL,
                ordinal BIGINT NOT NULL,
                period_id INTEGER NOT NULL,
                period_time_ms BIGINT NOT NULL,
                original_type VARCHAR NOT NULL,
                team_id VARCHAR,
                player_id VARCHAR,
                raw_payload VARCHAR NOT NULL,
                PRIMARY KEY (project_id, dataset_id, source_event_id)
            );

            CREATE TABLE IF NOT EXISTS provider_events (
                project_id VARCHAR NOT NULL,
                dataset_id VARCHAR NOT NULL,
                canonical_event_id VARCHAR NOT NULL,
                source_event_id VARCHAR NOT NULL,
                semantic_profile VARCHAR NOT NULL,
                event_type VARCHAR NOT NULL,
                subtype VARCHAR,
                period_id INTEGER NOT NULL,
                period_time_ms BIGINT NOT NULL,
                team_id VARCHAR,
                player_id VARCHAR,
                opponent_id VARCHAR,
                receiver_id VARCHAR,
                start_x DOUBLE,
                start_y DOUBLE,
                end_x DOUBLE,
                end_y DOUBLE,
                outcome BOOLEAN,
                facets_json VARCHAR NOT NULL,
                provenance_json VARCHAR NOT NULL,
                frame_id BIGINT,
                sync_offset_ms BIGINT,
                sync_method VARCHAR,
                sync_confidence DOUBLE,
                normalization_version VARCHAR NOT NULL,
                PRIMARY KEY (project_id, dataset_id, canonical_event_id)
            );

            ALTER TABLE provider_frame_metadata
                ADD COLUMN IF NOT EXISTS absolute_timestamp_ms BIGINT;
            ALTER TABLE provider_frame_metadata
                ADD COLUMN IF NOT EXISTS is_gap_fill BOOLEAN DEFAULT FALSE;
            ALTER TABLE provider_events
                ADD COLUMN IF NOT EXISTS normalization_version VARCHAR
                DEFAULT 'databallpro-1';

            -- AI tracking columns (Epic 4 Sprint 3). DuckDB 1.4 supports
            -- ADD COLUMN IF NOT EXISTS so re-running init_schema on an
            -- existing project DB is safe. Path A (CSV import) keeps these
            -- NULL; Path B (AI sidecar) populates them with pixel-space
            -- bboxes + class + per-track id + confidence.
            ALTER TABLE tracking_frames ADD COLUMN IF NOT EXISTS bbox_u DOUBLE;
            ALTER TABLE tracking_frames ADD COLUMN IF NOT EXISTS bbox_v DOUBLE;
            ALTER TABLE tracking_frames ADD COLUMN IF NOT EXISTS bbox_w DOUBLE;
            ALTER TABLE tracking_frames ADD COLUMN IF NOT EXISTS bbox_h DOUBLE;
            ALTER TABLE tracking_frames ADD COLUMN IF NOT EXISTS cls VARCHAR;
            ALTER TABLE tracking_frames ADD COLUMN IF NOT EXISTS track_id INTEGER;
            ALTER TABLE tracking_frames ADD COLUMN IF NOT EXISTS conf DOUBLE;
            ALTER TABLE tracking_frames ADD COLUMN IF NOT EXISTS team SMALLINT;
            ALTER TABLE tracking_frames ADD COLUMN IF NOT EXISTS source VARCHAR DEFAULT 'csv';

            -- video_id scopes AI tracking rows so a project with multiple
            -- clips keeps each clip's tracks separate (clear / count / load
            -- can all filter by video). NULL for legacy CSV rows; populated
            -- for every ai / ai-raw row inserted by `insert_ai_frames`.
            -- PK is NOT updated here (DuckDB can't drop a PK in place);
            -- per-video uniqueness is achieved by encoding video_id into
            -- player_id (`{video_id}::ai-track-{n}`).
            ALTER TABLE tracking_frames ADD COLUMN IF NOT EXISTS video_id VARCHAR;

            -- One-time cleanup: rows written before video_id existed have
            -- no way to attribute them to a clip, and the encoded-player_id
            -- format wasn't applied either (so they may collide on future
            -- inserts for a different video that happens to produce the
            -- same frame_id + track_id). Wipe them; the user can re-run
            -- tracking and now the data will be per-video.
            DELETE FROM tracking_frames
              WHERE source IN ('ai', 'ai-raw')
                AND (video_id IS NULL OR position('::ai-track-' IN player_id) = 0);

            -- Per-job streaming checkpoint marker. Last successfully
            -- committed frame; sidecar resumes from this on restart (G3
            -- foundation per F#10).
            CREATE TABLE IF NOT EXISTS ai_tracking_checkpoint (
                project_id VARCHAR NOT NULL,
                video_id VARCHAR NOT NULL,
                job_id VARCHAR NOT NULL,
                last_frame_id BIGINT NOT NULL,
                last_timestamp_ms BIGINT NOT NULL,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (project_id, video_id)
            );
            "#,
        )
        .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(())
    }

    /// Insert tracking frames in bulk using DuckDB Appender for performance.
    /// Timestamps are normalized: the minimum timestamp is subtracted so data starts at ~0.
    /// Returns the base epoch (seconds) that was subtracted, so it can be stored for later restoration.
    pub fn insert_tracking_data(
        &self,
        project_id: &str,
        frames: &[crate::models::TrackingFrame],
    ) -> AppResult<f64> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;

        let conn = &mut guard
            .as_mut()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;

        // 1. Compute base epoch for normalization.
        let epoch = frames
            .iter()
            .map(|f| f.timestamp)
            .fold(f64::INFINITY, f64::min);
        let epoch = if epoch.is_finite() { epoch } else { 0.0 };
        log::info!("Tracking epoch (base timestamp): {:.3}s", epoch);

        let expected_player_rows = frames
            .iter()
            .map(|frame| frame.players.len() as i64)
            .sum::<i64>();
        let expected_distinct_frames = frames
            .iter()
            .filter(|frame| !frame.players.is_empty())
            .map(|frame| frame.frame_id)
            .collect::<std::collections::HashSet<_>>()
            .len() as i64;
        let expected_ball_rows = frames.iter().filter(|frame| frame.ball.is_some()).count() as i64;
        let expected_metadata_rows = frames
            .iter()
            .filter(|frame| !frame.attributes.is_empty())
            .count() as i64;

        // 2. Load into connection-local staging tables. The active provider
        // dataset remains untouched until all appenders flush and row counts
        // have been validated.
        const CLEAR_STAGING_SQL: &str = r#"
            DROP TABLE IF EXISTS tracking_frames_import_stage;
            DROP TABLE IF EXISTS ball_positions_import_stage;
            DROP TABLE IF EXISTS frames_metadata_import_stage;
        "#;
        conn.execute_batch(CLEAR_STAGING_SQL)
            .map_err(|e| AppError::Database(e.to_string()))?;
        conn.execute_batch(
            r#"
            CREATE TEMP TABLE tracking_frames_import_stage AS
                SELECT * FROM tracking_frames WHERE FALSE;
            CREATE TEMP TABLE ball_positions_import_stage AS
                SELECT * FROM ball_positions WHERE FALSE;
            CREATE TEMP TABLE frames_metadata_import_stage AS
                SELECT * FROM frames_metadata WHERE FALSE;
            "#,
        )
        .map_err(|e| AppError::Database(e.to_string()))?;

        let import_result = (|| -> AppResult<f64> {
            {
                let mut appender = conn
                    .appender("tracking_frames_import_stage")
                    .map_err(|e| AppError::Database(e.to_string()))?;

                for frame in frames {
                    // Round, don't truncate: `as i64` floors toward zero,
                    // biasing every timestamp down by up to ~1 ms.
                    let timestamp_ms = ((frame.timestamp - epoch) * 1000.0).round() as i64;

                    for player in &frame.players {
                        appender
                            .append_row(duckdb::params![
                                project_id,
                                frame.frame_id,
                                timestamp_ms,
                                player.player_id,
                                player.team_id,
                                player.x,
                                player.y,
                                None::<f64>,    // speed
                                None::<f64>,    // bbox_u
                                None::<f64>,    // bbox_v
                                None::<f64>,    // bbox_w
                                None::<f64>,    // bbox_h
                                None::<String>, // cls
                                None::<i32>,    // track_id
                                None::<f64>,    // conf
                                None::<i16>,    // team
                                "csv",          // source
                                None::<String>, // provider data is not video-scoped
                            ])
                            .map_err(|e| {
                                log::error!("Staging appender frame error: {e}");
                                AppError::Database(e.to_string())
                            })?;
                    }
                }
                appender.flush().map_err(|e| {
                    log::error!("Staging appender flush error (frames): {e}");
                    AppError::Database(e.to_string())
                })?;
            }

            {
                let mut appender = conn
                    .appender("ball_positions_import_stage")
                    .map_err(|e| AppError::Database(e.to_string()))?;
                for frame in frames {
                    if let Some(ball) = &frame.ball {
                        appender
                            .append_row(duckdb::params![
                                project_id,
                                frame.frame_id,
                                ball.x,
                                ball.y,
                                ball.z.unwrap_or(0.0)
                            ])
                            .map_err(|e| {
                                log::error!("Staging appender ball error: {e}");
                                AppError::Database(e.to_string())
                            })?;
                    }
                }
                appender.flush().map_err(|e| {
                    log::error!("Staging appender flush error (ball): {e}");
                    AppError::Database(e.to_string())
                })?;
            }

            {
                let mut appender = conn
                    .appender("frames_metadata_import_stage")
                    .map_err(|e| AppError::Database(e.to_string()))?;
                for frame in frames {
                    if !frame.attributes.is_empty() {
                        let json_attr =
                            serde_json::to_string(&frame.attributes).unwrap_or_default();
                        appender
                            .append_row(duckdb::params![project_id, frame.frame_id, json_attr])
                            .map_err(|e| {
                                log::error!("Staging appender attributes error: {e}");
                                AppError::Database(e.to_string())
                            })?;
                    }
                }
                appender.flush().map_err(|e| {
                    log::error!("Staging appender flush error (attributes): {e}");
                    AppError::Database(e.to_string())
                })?;
            }

            let actual_player_rows: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM tracking_frames_import_stage",
                    [],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            let actual_distinct_frames: i64 = conn
                .query_row(
                    "SELECT COUNT(DISTINCT frame_id) FROM tracking_frames_import_stage",
                    [],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            let actual_ball_rows: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM ball_positions_import_stage",
                    [],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            let actual_metadata_rows: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM frames_metadata_import_stage",
                    [],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))?;

            let expected_counts = (
                expected_player_rows,
                expected_distinct_frames,
                expected_ball_rows,
                expected_metadata_rows,
            );
            let actual_counts = (
                actual_player_rows,
                actual_distinct_frames,
                actual_ball_rows,
                actual_metadata_rows,
            );
            if actual_counts != expected_counts {
                return Err(AppError::Database(format!(
                    "Provider tracking staging validation failed: expected \
                     players/frames/balls/metadata={expected_counts:?}, got {actual_counts:?}"
                )));
            }

            // 3. Swap only after validation. A constraint or I/O failure in
            // this transaction rolls back the deletes and preserves the last
            // known-good provider dataset. Per-video AI rows/checkpoints are
            // never included in the replacement.
            let tx = conn
                .transaction()
                .map_err(|e| AppError::Database(e.to_string()))?;
            tx.execute(
                "DELETE FROM tracking_frames
                 WHERE project_id = ? AND COALESCE(source, 'csv') = 'csv'",
                [project_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            tx.execute(
                "DELETE FROM ball_positions WHERE project_id = ?",
                [project_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            tx.execute(
                "DELETE FROM frames_metadata WHERE project_id = ?",
                [project_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            tx.execute("DELETE FROM data_gaps WHERE project_id = ?", [project_id])
                .map_err(|e| AppError::Database(e.to_string()))?;
            tx.execute_batch(
                r#"
                INSERT INTO tracking_frames
                    SELECT * FROM tracking_frames_import_stage;
                INSERT INTO ball_positions
                    SELECT * FROM ball_positions_import_stage;
                INSERT INTO frames_metadata
                    SELECT * FROM frames_metadata_import_stage;
                "#,
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            tx.commit().map_err(|e| AppError::Database(e.to_string()))?;

            Ok(epoch)
        })();

        // Staging data is never persistent application state.
        if let Err(error) = conn.execute_batch(CLEAR_STAGING_SQL) {
            log::warn!("Could not clear provider import staging tables: {error}");
        }

        import_result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{BallPosition, PlayerPosition, TrackingFrame};
    use std::collections::HashMap;

    fn make_frame(frame_id: i32, timestamp: f64) -> TrackingFrame {
        TrackingFrame {
            frame_id,
            timestamp,
            players: vec![PlayerPosition {
                player_id: "p1".into(),
                team_id: "Home".into(),
                x: 10.0,
                y: 20.0,
            }],
            ball: Some(BallPosition {
                x: 50.0,
                y: 50.0,
                z: None,
            }),
            attributes: HashMap::new(),
        }
    }

    fn setup_duckdb() -> DuckDb {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        db
    }

    #[test]
    fn test_insert_normalizes_unix_timestamps() {
        let db = setup_duckdb();

        // Simulate Unix epoch timestamps (e.g., 2023-11-11 19:00:00 UTC)
        let epoch_base = 1699725600.0;
        let frames = vec![
            make_frame(0, epoch_base),
            make_frame(1, epoch_base + 0.04),
            make_frame(2, epoch_base + 0.08),
        ];

        let epoch = db.insert_tracking_data("p1", &frames).unwrap();

        // Epoch should be the minimum timestamp
        assert!((epoch - epoch_base).abs() < 0.001);

        // Load back — timestamps should be normalized (starting near 0)
        let loaded = db.get_all_imported_tracking_frames("p1").unwrap();
        assert_eq!(loaded.len(), 3);
        assert!(
            loaded[0].timestamp.abs() < 0.001,
            "First frame should be ~0, got {}",
            loaded[0].timestamp
        );
        // Tolerance of 1ms: storage rounds f64 seconds to i64 ms (≤0.5ms error).
        assert!(
            (loaded[1].timestamp - 0.04).abs() < 0.001,
            "Second frame should be ~0.04, got {}",
            loaded[1].timestamp
        );
        assert!(
            (loaded[2].timestamp - 0.08).abs() < 0.001,
            "Third frame should be ~0.08, got {}",
            loaded[2].timestamp
        );
    }

    #[test]
    fn test_insert_already_relative_timestamps() {
        let db = setup_duckdb();

        // Already relative timestamps (starting at 0)
        let frames = vec![make_frame(0, 0.0), make_frame(1, 0.04), make_frame(2, 0.08)];

        let epoch = db.insert_tracking_data("p1", &frames).unwrap();

        // Epoch should be 0
        assert!(epoch.abs() < 0.001);

        let loaded = db.get_all_imported_tracking_frames("p1").unwrap();
        assert!((loaded[0].timestamp - 0.0).abs() < 0.001);
        assert!((loaded[1].timestamp - 0.04).abs() < 0.001);
    }

    #[test]
    fn test_insert_empty_frames_returns_zero_epoch() {
        let db = setup_duckdb();

        let epoch = db.insert_tracking_data("p1", &[]).unwrap();
        assert!((epoch - 0.0).abs() < 0.001);
    }

    #[test]
    fn test_get_frame_at_timestamp_uses_normalized_time() {
        let db = setup_duckdb();

        let epoch_base = 1699725600.0;
        let frames = vec![make_frame(0, epoch_base), make_frame(1, epoch_base + 1.0)];

        db.insert_tracking_data("p1", &frames).unwrap();

        // Query with normalized time (0.5s), not Unix time
        let frame = db.get_frame_at_timestamp("p1", 0.5).unwrap();
        assert!(frame.is_some());
        let frame = frame.unwrap();
        // Should match one of the two frames (closest to 0.5)
        assert!(
            frame.timestamp < 2.0,
            "Timestamp should be normalized, got {}",
            frame.timestamp
        );
    }

    #[test]
    fn test_reconnect_same_path_is_noop() {
        // Regression: on Windows, asking the singleton to "reopen" a
        // database it already has open (which happens when the Code Window
        // calls `open_project` after the main window already opened the
        // same project) used to fail because the live connection holds an
        // exclusive file lock against itself. The fix short-circuits when
        // the path matches: subsequent `connect` calls reuse the existing
        // connection. Use a real temp file rather than `:memory:` so the
        // Windows file-lock path is exercised in CI.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("regression.duckdb");

        let db = DuckDb::new();
        db.connect(&path).unwrap();
        db.init_schema().unwrap();

        // Second connect to the same path must succeed (no-op).
        db.connect(&path)
            .expect("second connect to same path must succeed (regression)");
        db.init_schema()
            .expect("schema init after reconnect must succeed");
    }

    #[test]
    fn test_connect_switches_to_different_path() {
        // Switching to a different path must drop the old connection and
        // open a fresh one — necessary when the user closes one project
        // and opens another within the same session.
        let dir = tempfile::tempdir().unwrap();
        let path_a = dir.path().join("project_a.duckdb");
        let path_b = dir.path().join("project_b.duckdb");

        let db = DuckDb::new();
        db.connect(&path_a).unwrap();
        db.init_schema().unwrap();
        db.insert_tracking_data("a", &[make_frame(0, 0.0)]).unwrap();

        // Switch to a different file. This must drop the connection to A
        // and open one to B; A's data must NOT be visible in B.
        db.connect(&path_b).unwrap();
        db.init_schema().unwrap();
        let frames = db.get_all_imported_tracking_frames("a").unwrap();
        assert!(
            frames.is_empty(),
            "switching paths must isolate data; got {} frames in fresh DB",
            frames.len()
        );
    }

    #[test]
    fn test_reimport_replaces_data() {
        let db = setup_duckdb();

        // First import
        let frames1 = vec![make_frame(0, 100.0), make_frame(1, 100.04)];
        let epoch1 = db.insert_tracking_data("p1", &frames1).unwrap();
        assert!((epoch1 - 100.0).abs() < 0.001);

        // Second import with different data
        let frames2 = vec![make_frame(0, 200.0), make_frame(1, 200.04)];
        let epoch2 = db.insert_tracking_data("p1", &frames2).unwrap();
        assert!((epoch2 - 200.0).abs() < 0.001);

        // Should only have the second import's data
        let loaded = db.get_all_imported_tracking_frames("p1").unwrap();
        assert_eq!(loaded.len(), 2);
        assert!(loaded[0].timestamp.abs() < 0.001); // Normalized to ~0
    }

    #[test]
    fn test_failed_staged_reimport_preserves_provider_and_ai_data() {
        let db = setup_duckdb();
        db.insert_tracking_data("p1", &[make_frame(7, 100.0)])
            .unwrap();

        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO tracking_frames (
                    project_id, frame_id, timestamp_ms, player_id, team_id, x, y,
                    source, video_id
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                duckdb::params![
                    "p1",
                    9_i64,
                    360_i64,
                    "video-a::ai-track-25",
                    "ai",
                    400.0,
                    300.0,
                    "ai",
                    "video-a"
                ],
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            conn.execute(
                "INSERT INTO ai_tracking_checkpoint (
                    project_id, video_id, job_id, last_frame_id, last_timestamp_ms
                 ) VALUES (?, ?, ?, ?, ?)",
                duckdb::params!["p1", "video-a", "job-1", 9_i64, 360_i64],
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(())
        })
        .unwrap();

        // Duplicate provider primary keys are accepted by unconstrained
        // staging, then deliberately fail during the transactional swap.
        let duplicate_frames = vec![make_frame(8, 200.0), make_frame(8, 200.04)];
        assert!(db.insert_tracking_data("p1", &duplicate_frames).is_err());

        let loaded = db.get_all_imported_tracking_frames("p1").unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].frame_id, 7);
        assert!(loaded[0].ball.is_some());

        let (ai_rows, checkpoint_rows): (i64, i64) = db
            .with_conn(|conn| {
                let ai_rows = conn
                    .query_row(
                        "SELECT COUNT(*) FROM tracking_frames
                         WHERE project_id = 'p1' AND source = 'ai'",
                        [],
                        |row| row.get(0),
                    )
                    .map_err(|error| AppError::Database(error.to_string()))?;
                let checkpoint_rows = conn
                    .query_row(
                        "SELECT COUNT(*) FROM ai_tracking_checkpoint
                         WHERE project_id = 'p1'",
                        [],
                        |row| row.get(0),
                    )
                    .map_err(|error| AppError::Database(error.to_string()))?;
                Ok((ai_rows, checkpoint_rows))
            })
            .unwrap();
        assert_eq!(ai_rows, 1);
        assert_eq!(checkpoint_rows, 1);
    }
}
