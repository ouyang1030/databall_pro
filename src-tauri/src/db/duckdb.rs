//! DuckDB database for tracking data
//!
//! Optimized for analytical queries over large tracking datasets.
//! Columnar storage enables fast aggregations and frame lookups.

use crate::error::{AppError, AppResult};
use duckdb::{Config, Connection};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Timeout for DuckDB connection attempts (seconds).
/// DuckDB can hang indefinitely when stale WAL/lock files exist from a crashed session.
const CONNECT_TIMEOUT_SECS: u64 = 8;

/// Tracks the currently open database alongside its path, so `connect`
/// can short-circuit when asked to reopen the same file (which on Windows
/// would otherwise hit a self-collision on the file lock — see `connect`).
struct ConnState {
    path: PathBuf,
    conn: Connection,
}

/// DuckDB database wrapper for tracking data
pub struct DuckDb {
    inner: Mutex<Option<ConnState>>,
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

        // 1. Delete existing data for this project (to allow re-import)
        let tx = conn
            .transaction()
            .map_err(|e| AppError::Database(e.to_string()))?;

        tx.execute(
            "DELETE FROM tracking_frames WHERE project_id = ?",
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

        tx.commit().map_err(|e| AppError::Database(e.to_string()))?;

        // 2. Compute base epoch for normalization
        let epoch = frames
            .iter()
            .map(|f| f.timestamp)
            .fold(f64::INFINITY, f64::min);
        let epoch = if epoch.is_finite() { epoch } else { 0.0 };
        log::info!("Tracking epoch (base timestamp): {:.3}s", epoch);

        // 3. Use Appender for tracking_frames (timestamps normalized by subtracting epoch)
        {
            let mut appender = conn
                .appender("tracking_frames")
                .map_err(|e| AppError::Database(e.to_string()))?;

            for frame in frames {
                let timestamp_ms = ((frame.timestamp - epoch) * 1000.0) as i64;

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
                            None::<f64>, // speed
                        ])
                        .map_err(|e| {
                            log::error!("Appender frame error: {e}");
                            AppError::Database(e.to_string())
                        })?;
                }
            }
            appender.flush().map_err(|e| {
                log::error!("Appender flush error (frames): {e}");
                AppError::Database(e.to_string())
            })?;
        }

        // Use Appender for ball_positions
        {
            let mut appender = conn
                .appender("ball_positions")
                .map_err(|e| AppError::Database(e.to_string()))?;

            for frame in frames {
                if let Some(ball) = &frame.ball {
                    let z = ball.z.unwrap_or(0.0);
                    appender
                        .append_row(duckdb::params![
                            project_id,
                            frame.frame_id,
                            ball.x,
                            ball.y,
                            z
                        ])
                        .map_err(|e| {
                            log::error!("Appender ball error: {e}");
                            AppError::Database(e.to_string())
                        })?;
                }
            }
            appender.flush().map_err(|e| {
                log::error!("Appender flush error (ball): {e}");
                AppError::Database(e.to_string())
            })?;
        }

        // Use Appender for frames_metadata
        {
            let mut appender = conn
                .appender("frames_metadata")
                .map_err(|e| AppError::Database(e.to_string()))?;

            for frame in frames {
                if !frame.attributes.is_empty() {
                    let json_attr = serde_json::to_string(&frame.attributes).unwrap_or_default();
                    appender
                        .append_row(duckdb::params![project_id, frame.frame_id, json_attr])
                        .map_err(|e| {
                            log::error!("Appender attributes error: {e}");
                            AppError::Database(e.to_string())
                        })?;
                }
            }
            appender.flush().map_err(|e| {
                log::error!("Appender flush error (attributes): {e}");
                AppError::Database(e.to_string())
            })?;
        }

        Ok(epoch)
    }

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
                SELECT frame_id, timestamp_ms
                FROM tracking_frames
                WHERE project_id = ?
                ORDER BY ABS(timestamp_ms - ?)
                LIMIT 1
                "#,
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

        let frame_info: Option<(i32, i64)> = stmt
            .query_row([&project_id as &dyn duckdb::ToSql, &timestamp_ms], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .ok();

        let Some((frame_id, actual_ts)) = frame_info else {
            return Ok(None);
        };

        // Get all players for this frame
        let mut player_stmt = conn
            .prepare(
                r#"
                SELECT player_id, team_id, x, y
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

        let attributes = if let Some(json_str) = attributes_json {
            serde_json::from_str(&json_str).unwrap_or_default()
        } else {
            std::collections::HashMap::new()
        };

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

        // 1. Fetch all Players
        let mut player_stmt = conn
            .prepare(
                r#"
                SELECT frame_id, timestamp_ms, player_id, team_id, x, y
                FROM tracking_frames
                WHERE project_id = ?
                ORDER BY frame_id
                "#,
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

        // Temporary storage: FrameID -> (Timestamp, Players)
        use std::collections::HashMap;
        let mut frames_map: HashMap<i32, (i64, Vec<crate::models::PlayerPosition>)> =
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
                Ok((frame_id, timestamp_ms, p))
            })
            .map_err(|e| AppError::Database(e.to_string()))?;

        for res in player_iter {
            let (fid, ts, p) = res.map_err(|e| AppError::Database(e.to_string()))?;
            let entry = frames_map.entry(fid).or_insert((ts, Vec::new()));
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
            .map(|(fid, (ts, players))| crate::models::TrackingFrame {
                frame_id: fid,
                timestamp: ts as f64 / 1000.0,
                players,
                ball: balls_map.remove(&fid),
                attributes: attr_map.remove(&fid).unwrap_or_default(),
            })
            .collect();

        frames.sort_by_key(|f| f.frame_id);

        Ok(frames)
    }

    /// Compute physical metrics per player using DuckDB window functions
    /// Optionally filters to specific time ranges (for annotation-based metrics)
    pub fn compute_physical_metrics(
        &self,
        project_id: &str,
        time_ranges: Option<Vec<(f64, f64)>>,
    ) -> AppResult<Vec<crate::models::PlayerPhysicalMetrics>> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;

        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;

        // Build time range filter clause (validate floats to prevent SQL injection)
        let time_filter = if let Some(ref ranges) = time_ranges {
            if ranges.is_empty() {
                return Ok(Vec::new());
            }
            for (start, end) in ranges {
                if !start.is_finite() || !end.is_finite() {
                    return Err(AppError::Validation(
                        "Invalid time range: values must be finite".into(),
                    ));
                }
            }
            let conditions: Vec<String> = ranges
                .iter()
                .map(|(start, end)| format!("(timestamp_ms BETWEEN {start} AND {end})"))
                .collect();
            format!("AND ({})", conditions.join(" OR "))
        } else {
            String::new()
        };

        // Speed zone thresholds (m/s, converted from km/h):
        //   Walk:   0 - 1.944 m/s  (0 - 7 km/h)
        //   Jog:    1.944 - 3.889  (7 - 14 km/h)
        //   Run:    3.889 - 5.556  (14 - 20 km/h)
        //   HSR:    5.556 - 6.944  (20 - 25 km/h)
        //   Sprint: > 6.944        (> 25 km/h)
        // Data quality: max dt 500ms, speed cap 13.0 m/s
        let sql = format!(
            r#"
            WITH ordered AS (
                SELECT
                    player_id, team_id, frame_id, timestamp_ms, x, y,
                    LAG(x) OVER w AS prev_x,
                    LAG(y) OVER w AS prev_y,
                    LAG(timestamp_ms) OVER w AS prev_ts
                FROM tracking_frames
                WHERE project_id = ? {time_filter}
                WINDOW w AS (PARTITION BY player_id ORDER BY frame_id)
            ),
            with_dt AS (
                SELECT *,
                    CASE WHEN prev_ts IS NOT NULL
                        THEN timestamp_ms - prev_ts
                        ELSE NULL END AS dt_ms
                FROM ordered
            ),
            with_speed AS (
                SELECT *,
                    CASE WHEN dt_ms IS NOT NULL AND dt_ms > 0 AND dt_ms <= 500
                        THEN SQRT(POW(x - prev_x, 2) + POW(y - prev_y, 2))
                             / (dt_ms / 1000.0)
                        ELSE NULL END AS speed_ms,
                    CASE WHEN dt_ms IS NOT NULL AND dt_ms > 0 AND dt_ms <= 500
                        THEN SQRT(POW(x - prev_x, 2) + POW(y - prev_y, 2))
                        ELSE 0 END AS dist_m
                FROM with_dt
            )
            SELECT
                player_id,
                COALESCE(team_id, 'Unknown') AS team_id,
                COALESCE(SUM(dist_m) / 1000.0, 0) AS total_distance_km,
                -- 5 speed zones (km/h thresholds converted to m/s)
                COALESCE(SUM(CASE WHEN speed_ms IS NOT NULL AND speed_ms <= 1.944 THEN dist_m ELSE 0 END) / 1000.0, 0) AS walk_distance_km,
                COALESCE(SUM(CASE WHEN speed_ms > 1.944 AND speed_ms <= 3.889 THEN dist_m ELSE 0 END) / 1000.0, 0) AS jog_distance_km,
                COALESCE(SUM(CASE WHEN speed_ms > 3.889 AND speed_ms <= 5.556 THEN dist_m ELSE 0 END) / 1000.0, 0) AS run_distance_km,
                COALESCE(SUM(CASE WHEN speed_ms > 5.556 AND speed_ms <= 6.944 THEN dist_m ELSE 0 END) / 1000.0, 0) AS hsr_distance_km,
                COALESCE(SUM(CASE WHEN speed_ms > 6.944 AND speed_ms <= 13.0 THEN dist_m ELSE 0 END) / 1000.0, 0) AS sprint_distance_km,
                COALESCE(MAX(CASE WHEN speed_ms <= 13.0 THEN speed_ms ELSE NULL END), 0) AS max_speed,
                COALESCE(AVG(CASE WHEN speed_ms IS NOT NULL AND speed_ms <= 13.0 THEN speed_ms ELSE NULL END), 0) AS avg_speed
            FROM with_speed
            GROUP BY player_id, team_id
            ORDER BY player_id
            "#
        );

        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| AppError::Database(e.to_string()))?;

        let metrics: Vec<crate::models::PlayerPhysicalMetrics> = stmt
            .query_map([project_id], |row| {
                Ok(crate::models::PlayerPhysicalMetrics {
                    player_id: row.get(0)?,
                    team_id: row.get(1)?,
                    total_distance_km: row.get(2)?,
                    walk_distance_km: row.get(3)?,
                    jog_distance_km: row.get(4)?,
                    run_distance_km: row.get(5)?,
                    hsr_distance_km: row.get(6)?,
                    sprint_distance_km: row.get(7)?,
                    max_speed: row.get(8)?,
                    avg_speed: row.get(9)?,
                })
            })
            .map_err(|e| AppError::Database(e.to_string()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Database(e.to_string()))?;

        Ok(metrics)
    }

    /// Compute cumulative team distance per minute for time-series chart
    pub fn compute_team_distance_timeline(
        &self,
        project_id: &str,
    ) -> AppResult<Vec<crate::models::TeamDistanceTimeSeries>> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;

        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;

        let sql = r#"
            WITH ts_bounds AS (
                SELECT MIN(timestamp_ms) AS min_ts
                FROM tracking_frames
                WHERE project_id = ?
            ),
            ordered AS (
                SELECT
                    tf.player_id, tf.team_id, tf.frame_id, tf.timestamp_ms, tf.x, tf.y,
                    LAG(tf.x) OVER w AS prev_x,
                    LAG(tf.y) OVER w AS prev_y,
                    LAG(tf.timestamp_ms) OVER w AS prev_ts
                FROM tracking_frames tf
                WHERE tf.project_id = ?
                WINDOW w AS (PARTITION BY tf.player_id ORDER BY tf.frame_id)
            ),
            with_dist AS (
                SELECT
                    o.team_id,
                    CAST(FLOOR((o.timestamp_ms - b.min_ts) / 60000.0) AS INTEGER) AS minute,
                    CASE WHEN o.prev_ts IS NOT NULL
                            AND (o.timestamp_ms - o.prev_ts) > 0
                            AND (o.timestamp_ms - o.prev_ts) <= 500
                        THEN SQRT(POW(o.x - o.prev_x, 2) + POW(o.y - o.prev_y, 2))
                        ELSE 0 END AS dist_m
                FROM ordered o
                CROSS JOIN ts_bounds b
            )
            SELECT
                COALESCE(team_id, 'Unknown') AS team_id,
                minute,
                SUM(dist_m) / 1000.0 AS distance_km
            FROM with_dist
            GROUP BY team_id, minute
            ORDER BY team_id, minute
        "#;

        let mut stmt = conn
            .prepare(sql)
            .map_err(|e| AppError::Database(e.to_string()))?;

        let results: Vec<crate::models::TeamDistanceTimeSeries> = stmt
            .query_map([project_id, project_id], |row| {
                Ok(crate::models::TeamDistanceTimeSeries {
                    team_id: row.get(0)?,
                    minute: row.get(1)?,
                    distance_km: row.get(2)?,
                })
            })
            .map_err(|e| AppError::Database(e.to_string()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Database(e.to_string()))?;

        Ok(results)
    }

    /// Insert detected data gaps
    pub fn insert_data_gaps(
        &self,
        project_id: &str,
        gaps: &[crate::models::GapInterval],
    ) -> AppResult<()> {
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

        // Replace existing gaps for this project
        tx.execute("DELETE FROM data_gaps WHERE project_id = ?", [project_id])
            .map_err(|e| AppError::Database(e.to_string()))?;

        {
            let mut stmt = tx
                .prepare("INSERT INTO data_gaps (project_id, start_ts, end_ts, gap_type) VALUES (?, ?, ?, ?)")
                .map_err(|e| AppError::Database(e.to_string()))?;

            for gap in gaps {
                stmt.execute(duckdb::params![
                    project_id,
                    gap.start,
                    gap.end,
                    format!("{:?}", gap.gap_type) // Assumes enum Display/Debug
                ])
                .map_err(|e| AppError::Database(e.to_string()))?;
            }
        }

        tx.commit().map_err(|e| AppError::Database(e.to_string()))?;

        Ok(())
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
        let loaded = db.get_all_tracking_frames("p1").unwrap();
        assert_eq!(loaded.len(), 3);
        assert!(
            loaded[0].timestamp.abs() < 0.002,
            "First frame should be ~0, got {}",
            loaded[0].timestamp
        );
        // Tolerance of 2ms due to f64→i64 ms truncation during storage
        assert!(
            (loaded[1].timestamp - 0.04).abs() < 0.002,
            "Second frame should be ~0.04, got {}",
            loaded[1].timestamp
        );
        assert!(
            (loaded[2].timestamp - 0.08).abs() < 0.002,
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

        let loaded = db.get_all_tracking_frames("p1").unwrap();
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
        let frames = db.get_all_tracking_frames("a").unwrap();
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
        let loaded = db.get_all_tracking_frames("p1").unwrap();
        assert_eq!(loaded.len(), 2);
        assert!(loaded[0].timestamp.abs() < 0.001); // Normalized to ~0
    }
}
