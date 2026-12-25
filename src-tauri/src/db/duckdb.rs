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
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex,
};

/// Snapshot of the streaming checkpoint marker a tracking job writes as it
/// goes. No command exposes it: only the integration tests read it back.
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

/// Tracks the currently open database alongside its path, so `connect`
/// can short-circuit when asked to reopen the same file (which on Windows
/// would otherwise hit a self-collision on the file lock — see `connect`).
pub(super) struct ConnState {
    pub(super) path: PathBuf,
    pub(super) conn: Connection,
}

/// Schema level reached by the idempotent baseline batch in `init_schema`.
/// Every database that batch has run against is at this version, including
/// project files written before `schema_version` existed.
const BASELINE_SCHEMA_VERSION: i32 = 1;

/// Run-once migrations applied in order after the baseline, for changes the
/// baseline cannot express idempotently — renames, type changes, data
/// backfills. Strictly append-only: never edit or renumber an existing entry,
/// because databases in the field have already recorded it as applied.
const MIGRATIONS: &[(i32, &str)] = &[
    // A marker, not a change: `rekey_provider_events_by_event_id` has already
    // rebuilt the table by the time this runs, going by its shape. Recording
    // a version for it lets a build from before the rekey see a ledger newer
    // than it knows and say so in its log, where it would otherwise only fail
    // on the missing `canonical_event_id` column.
    (3, "SELECT 1;"),
];

/// The lowest version a `MIGRATIONS` entry may take. Version 2 is already
/// recorded in project files a development build wrote in July 2026, for a
/// migration that did not survive, so an entry numbered 2 would be skipped in
/// exactly those files. A test holds `MIGRATIONS` to it.
#[cfg(test)]
const FIRST_FREE_MIGRATION_VERSION: i32 = 3;

/// Rebuilds a `provider_events` table that is still keyed by the
/// `canonical_event_id` text — `event-<n>` for a native bundle, a UUID for a
/// CSV — so that it is keyed by the integer `event_id` the baseline now
/// creates.
///
/// An event keeps the number it was already exported under: its raw row's
/// ordinal, else the `<n>` of `event-<n>`, else a numeric source id (`<n>` or
/// `csv-<n>`). Where a dataset gave two events the same number, or none, the
/// first keeps it and the others take the numbers after the dataset's highest.
/// A primary key cannot be altered in place, so the table is rebuilt; the
/// `CREATE TABLE` here must stay the baseline's.
const REKEY_PROVIDER_EVENTS_BY_EVENT_ID: &str = r#"
CREATE TABLE provider_events_rekeyed AS
WITH candidates AS (
    SELECT event.*,
           COALESCE(
               raw.ordinal,
               TRY_CAST(NULLIF(regexp_extract(event.canonical_event_id, '^event-([0-9]+)$', 1), '') AS BIGINT),
               TRY_CAST(event.source_event_id AS BIGINT),
               TRY_CAST(NULLIF(regexp_extract(event.source_event_id, '^csv-([0-9]+)$', 1), '') AS BIGINT)
           ) AS candidate
      FROM provider_events AS event
      LEFT JOIN provider_raw_events AS raw
        ON raw.project_id = event.project_id
       AND raw.dataset_id = event.dataset_id
       AND raw.source_event_id = event.source_event_id
),
ranked AS (
    SELECT *,
           ROW_NUMBER() OVER (
               PARTITION BY project_id, dataset_id, candidate
               ORDER BY period_id, period_time_ms, canonical_event_id
           ) AS occurrence,
           COALESCE(MAX(candidate) OVER (PARTITION BY project_id, dataset_id), -1) AS highest
      FROM candidates
)
SELECT * EXCLUDE (candidate, occurrence, highest, canonical_event_id),
       CASE WHEN candidate IS NOT NULL AND occurrence = 1 THEN candidate
            ELSE highest + ROW_NUMBER() OVER (
                     PARTITION BY project_id, dataset_id,
                                  (candidate IS NOT NULL AND occurrence = 1)
                     ORDER BY period_id, period_time_ms, canonical_event_id
                 )
       END AS event_id
  FROM ranked;

DROP TABLE provider_events;

CREATE TABLE provider_events (
    project_id VARCHAR NOT NULL,
    dataset_id VARCHAR NOT NULL,
    event_id BIGINT NOT NULL,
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
    PRIMARY KEY (project_id, dataset_id, event_id)
);

INSERT INTO provider_events
SELECT project_id, dataset_id, event_id, source_event_id, semantic_profile,
       event_type, subtype, period_id, period_time_ms, team_id, player_id,
       opponent_id, receiver_id, start_x, start_y, end_x, end_y, outcome,
       facets_json, provenance_json, frame_id, sync_offset_ms, sync_method,
       sync_confidence, COALESCE(normalization_version, 'databallpro-1')
  FROM provider_events_rekeyed;

DROP TABLE provider_events_rekeyed;
"#;

/// Applies `REKEY_PROVIDER_EVENTS_BY_EVENT_ID` to a database that still has the
/// old key, and does nothing to one that does not.
///
/// It is decided by the table's shape rather than by a ledger version: the
/// ledger of a real project file already claimed the next version without the
/// table having changed, and a change this one skips leaves every provider
/// query failing on a missing column.
fn rekey_provider_events_by_event_id(conn: &mut Connection) -> AppResult<()> {
    let keyed_by_text: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM information_schema.columns
              WHERE table_name = 'provider_events'
                AND column_name = 'canonical_event_id'",
            [],
            |row| row.get(0),
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    if !keyed_by_text {
        return Ok(());
    }
    log::info!("Rekeying provider_events by event_id");
    let tx = conn
        .transaction()
        .map_err(|error| AppError::Database(error.to_string()))?;
    tx.execute_batch(REKEY_PROVIDER_EVENTS_BY_EVENT_ID)
        .map_err(|error| AppError::Database(error.to_string()))?;
    tx.commit()
        .map_err(|error| AppError::Database(error.to_string()))
}

/// Rebuilds `provider_tracking_frames` without a primary key. DuckDB cannot
/// drop one in place; the `CREATE TABLE` here must stay the baseline's.
const UNKEY_PROVIDER_TRACKING_FRAMES: &str = r#"
CREATE TABLE provider_tracking_frames_unkeyed (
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
    y DOUBLE NOT NULL
);

INSERT INTO provider_tracking_frames_unkeyed BY NAME
SELECT * FROM provider_tracking_frames;

DROP TABLE provider_tracking_frames;

ALTER TABLE provider_tracking_frames_unkeyed RENAME TO provider_tracking_frames;
"#;

/// Applies `UNKEY_PROVIDER_TRACKING_FRAMES` to a database whose player rows
/// still have the key, going by the table and not by a ledger version, as
/// `rekey_provider_events_by_event_id` does.
fn unkey_provider_tracking_frames(conn: &mut Connection) -> AppResult<()> {
    let keyed: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM duckdb_constraints()
              WHERE table_name = 'provider_tracking_frames'
                AND constraint_type = 'PRIMARY KEY'",
            [],
            |row| row.get(0),
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    if !keyed {
        return Ok(());
    }
    log::info!("Rebuilding provider_tracking_frames without its primary key");
    let tx = conn
        .transaction()
        .map_err(|error| AppError::Database(error.to_string()))?;
    tx.execute_batch(UNKEY_PROVIDER_TRACKING_FRAMES)
        .map_err(|error| AppError::Database(error.to_string()))?;
    tx.commit()
        .map_err(|error| AppError::Database(error.to_string()))
}

/// Bring the connected database up to the latest known schema version.
///
/// Each pending migration runs inside its own transaction together with its
/// ledger row, so a failure can never leave `schema_version` claiming a
/// migration that did not fully apply.
fn apply_schema_migrations(conn: &mut Connection) -> AppResult<()> {
    let current_version: i32 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_version",
            [],
            |row| row.get(0),
        )
        .map_err(|error| AppError::Database(error.to_string()))?;

    if current_version < BASELINE_SCHEMA_VERSION {
        conn.execute(
            "INSERT INTO schema_version (version) VALUES (?)",
            [BASELINE_SCHEMA_VERSION],
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    }

    let latest_known = MIGRATIONS
        .last()
        .map(|(version, _)| *version)
        .unwrap_or(BASELINE_SCHEMA_VERSION);
    if current_version > latest_known {
        // Opening a project written by a newer build. Every read is
        // column-name based, so this is usually harmless — but say so rather
        // than let a puzzling downstream error be the first sign.
        log::warn!(
            "DuckDB schema version {current_version} is newer than this build knows \
             ({latest_known}); the project may have been written by a newer release"
        );
        return Ok(());
    }

    for (version, sql) in MIGRATIONS {
        if *version <= current_version {
            continue;
        }
        log::info!("Applying DuckDB schema migration v{version}");
        let tx = conn
            .transaction()
            .map_err(|error| AppError::Database(error.to_string()))?;
        tx.execute_batch(sql)
            .map_err(|error| AppError::Database(error.to_string()))?;
        tx.execute(
            "INSERT INTO schema_version (version) VALUES (?)",
            [*version],
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
        tx.commit()
            .map_err(|error| AppError::Database(error.to_string()))?;
    }

    Ok(())
}

/// DuckDB database wrapper for tracking data
pub struct DuckDb {
    // Private: the sibling modules under `db/` extend the type with their own
    // `impl DuckDb { ... }` blocks, and every one of them reaches the
    // connection through `with_conn` / `with_conn_mut`. They used to reach
    // past them into the mutex instead, which is how twenty-three copies of
    // the lock-then-unwrap preamble grew here.
    pub(super) inner: Mutex<Option<ConnState>>,
    pub(super) active_writers: Arc<AtomicUsize>,
}

pub struct DuckDbWriteLease {
    active_writers: Arc<AtomicUsize>,
}

impl Drop for DuckDbWriteLease {
    fn drop(&mut self) {
        self.active_writers.fetch_sub(1, Ordering::AcqRel);
    }
}

impl Default for DuckDb {
    fn default() -> Self {
        Self {
            inner: Mutex::new(None),
            active_writers: Arc::new(AtomicUsize::new(0)),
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

    fn open_connection(path: &Path) -> AppResult<Connection> {
        let config = Config::default()
            .enable_autoload_extension(false)
            .map_err(|e| AppError::Database(e.to_string()))?;
        Connection::open_with_flags(path, config).map_err(|e| AppError::Database(e.to_string()))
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
    /// On a true path change, the replacement is opened before the old
    /// connection is dropped. A failed open therefore leaves the current
    /// project usable. Recovery WAL files are never deleted by this path.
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
        // every other window (Code Window, Telestration, …) sees the same
        // singleton. Asking it to reopen the same database doesn't help
        // anyone and on Windows actively breaks because the live connection
        // holds the file lock against itself.
        if let Some(state) = guard.as_ref() {
            if state.path == path {
                log::debug!("DuckDB already connected to {:?}, reusing", path);
                return Ok(());
            }
        }

        if self.active_writers.load(Ordering::Acquire) > 0 {
            return Err(AppError::Validation(
                "Wait for the active tracking/import task to finish before switching projects"
                    .into(),
            ));
        }

        let conn = Self::open_connection(path)?;

        *guard = Some(ConnState {
            path: path.to_path_buf(),
            conn,
        });
        Ok(())
    }

    pub fn connected_path(&self) -> AppResult<Option<PathBuf>> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        Ok(guard.as_ref().map(|state| state.path.clone()))
    }

    pub fn begin_write_session_at(
        &self,
        expected_path: impl AsRef<Path>,
    ) -> AppResult<DuckDbWriteLease> {
        let expected = expected_path.as_ref();
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        match guard.as_ref() {
            Some(state) if state.path == expected => {
                self.active_writers.fetch_add(1, Ordering::AcqRel);
                Ok(DuckDbWriteLease {
                    active_writers: Arc::clone(&self.active_writers),
                })
            }
            Some(state) => Err(AppError::Database(format!(
                "Database is connected to {}, not {}",
                state.path.display(),
                expected.display()
            ))),
            None => Err(AppError::Database("Database not initialized".to_string())),
        }
    }

    /// Read access to the connection. Locks for the duration of the closure.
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

    /// Write access to the connection. Required for `transaction()` and for
    /// the appender, both of which need `&mut Connection`.
    ///
    /// This exists so that the sibling modules under `db/` do not each
    /// hand-roll the lock-then-unwrap preamble: two error strings, an
    /// `as_mut().ok_or_else()`, and a lock whose scope is whatever the
    /// function happens to end at. Twenty-three copies of it lived here
    /// before, which is twenty-three chances to widen that scope by accident.
    pub fn with_conn_mut<F, T>(&self, f: F) -> AppResult<T>
    where
        F: FnOnce(&mut Connection) -> AppResult<T>,
    {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;

        match guard.as_mut() {
            Some(state) => f(&mut state.conn),
            None => Err(AppError::Database("Database not initialized".to_string())),
        }
    }

    /// Initialize the database schema for tracking data.
    ///
    /// The batch below is the *baseline*: every statement is idempotent
    /// (`CREATE TABLE IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`), so it runs
    /// on every open and brings any database — fresh or from a release that
    /// predates versioning — up to `BASELINE_SCHEMA_VERSION`. Changes that
    /// cannot be written idempotently, such as renaming a column, changing a
    /// type or backfilling rows, belong in `MIGRATIONS` instead, where each
    /// entry runs exactly once and is recorded in `schema_version`.
    pub fn init_schema(&self) -> AppResult<()> {
        self.with_conn_mut(|conn| {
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

                -- No primary key: a match has millions of these rows, and keeping
                -- an index of them took most of the time a replacement took.
                -- `assert_unique_player_rows` checks what the key guaranteed.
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
                    y DOUBLE NOT NULL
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

                -- A file from before `event_id` keeps its old table here and is
                -- rebuilt by `rekey_provider_events_by_event_id` below.
                CREATE TABLE IF NOT EXISTS provider_events (
                    project_id VARCHAR NOT NULL,
                    dataset_id VARCHAR NOT NULL,
                    event_id BIGINT NOT NULL,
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
                    PRIMARY KEY (project_id, dataset_id, event_id)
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
                -- can all filter by video). NULL for pre-pipeline rows; populated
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

                -- Ordered migration ledger. The baseline above is idempotent, so a
                -- database that predates this table is already at the baseline and
                -- is simply stamped below.
                CREATE TABLE IF NOT EXISTS schema_version (
                    version INTEGER PRIMARY KEY,
                    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                );
                "#,
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

            rekey_provider_events_by_event_id(conn)?;
            // The table works with the key too, only slower, so a project that
            // cannot be rebuilt now still opens; the next open tries again.
            if let Err(error) = unkey_provider_tracking_frames(conn) {
                log::warn!("Could not drop the key of provider_tracking_frames: {error}");
            }
            apply_schema_migrations(conn)
        })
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
        }
    }

    /// Stage `frames` as an active CSV-import dataset, mirroring what
    /// `stream_provider_tracking` does for the CanonicalCsv adapter: timestamps
    /// are normalized against the earliest frame, and no coordinate transform is
    /// recorded so the rows read back unscaled.
    fn stage_csv_import(db: &DuckDb, project_id: &str, frames: &[TrackingFrame]) {
        use crate::models::{ProviderBundleKind, ProviderFrameSample, ProviderPlayerSample};
        db.begin_provider_dataset(crate::db::NewProviderDataset {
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
                    absolute_timestamp_ms: (frame.timestamp > 1_000_000_000.0)
                        .then_some((frame.timestamp * 1000.0).round() as i64),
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
        db.append_provider_frames(project_id, "csv-dataset", &samples)
            .unwrap();
        if !samples.is_empty() {
            db.activate_provider_dataset(
                project_id,
                "csv-dataset",
                ProviderBundleKind::CanonicalCsv,
                Vec::new(),
                Vec::new(),
            )
            .unwrap();
        }
    }

    fn setup_duckdb() -> DuckDb {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        db
    }

    /// `provider_events` as every project file had it before `event_id`.
    const LEGACY_PROVIDER_EVENTS: &str = r#"
        DROP TABLE provider_events;
        CREATE TABLE provider_events (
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
            normalization_version VARCHAR DEFAULT 'databallpro-1',
            PRIMARY KEY (project_id, dataset_id, canonical_event_id)
        );
    "#;

    fn known_versions() -> Vec<i32> {
        std::iter::once(BASELINE_SCHEMA_VERSION)
            .chain(MIGRATIONS.iter().map(|(version, _)| *version))
            .collect()
    }

    fn recorded_versions(db: &DuckDb) -> Vec<i32> {
        db.with_conn(|conn| {
            let mut statement = conn
                .prepare("SELECT version FROM schema_version ORDER BY version")
                .map_err(|error| AppError::Database(error.to_string()))?;
            let versions = statement
                .query_map([], |row| row.get::<_, i32>(0))
                .map_err(|error| AppError::Database(error.to_string()))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(versions)
        })
        .unwrap()
    }

    #[test]
    fn a_fresh_database_records_every_schema_version() {
        let db = setup_duckdb();
        assert_eq!(recorded_versions(&db), known_versions());
    }

    #[test]
    fn reopening_a_database_does_not_restamp_the_schema_version() {
        let db = setup_duckdb();
        db.init_schema().unwrap();
        db.init_schema().unwrap();
        // A duplicate stamp would violate the primary key, so a second row here
        // would mean init_schema had already started failing on reopen.
        assert_eq!(recorded_versions(&db), known_versions());
    }

    /// A project file written before the ledger existed has no `schema_version`
    /// table, but the idempotent baseline has already brought it up to the
    /// baseline, so it must be stamped there and then migrated like any other.
    #[test]
    fn a_database_predating_the_ledger_is_stamped_at_the_baseline() {
        let db = setup_duckdb();
        db.with_conn(|conn| {
            conn.execute_batch(LEGACY_PROVIDER_EVENTS)
                .map_err(|error| AppError::Database(error.to_string()))?;
            conn.execute_batch(
                "INSERT INTO tracking_frames
                     (project_id, frame_id, timestamp_ms, player_id, x, y)
                 VALUES ('legacy', 0, 0, 'p1', 1.0, 2.0);
                 DROP TABLE schema_version;",
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(())
        })
        .unwrap();

        db.init_schema().unwrap();

        assert_eq!(recorded_versions(&db), known_versions());
        let surviving_rows: i64 = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM tracking_frames WHERE project_id = 'legacy'",
                    [],
                    |row| row.get(0),
                )
                .map_err(|error| AppError::Database(error.to_string()))
            })
            .unwrap();
        assert_eq!(surviving_rows, 1);
    }

    #[test]
    fn a_database_from_a_newer_build_opens_without_rewriting_its_ledger() {
        let db = setup_duckdb();
        db.with_conn(|conn| {
            conn.execute("INSERT INTO schema_version (version) VALUES (?)", [999])
                .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(())
        })
        .unwrap();

        db.init_schema().unwrap();
        let mut expected = known_versions();
        expected.push(999);
        assert_eq!(
            recorded_versions(&db),
            expected,
            "a newer ledger must be left exactly as found"
        );
    }

    /// A project written before `event_id` existed: native rows named
    /// `event-<n>`, CSV rows named by UUID, some sharing a number or having
    /// none.
    #[test]
    fn provider_events_from_before_event_id_keep_their_numbers() {
        let db = setup_duckdb();
        db.with_conn(|conn| {
            conn.execute_batch(LEGACY_PROVIDER_EVENTS)
                .map_err(|error| AppError::Database(error.to_string()))?;
            conn.execute_batch(
                r#"
                INSERT INTO provider_raw_events
                    (project_id, dataset_id, source_event_id, ordinal, period_id,
                     period_time_ms, original_type, raw_payload)
                VALUES ('p', 'native', '2936049361', 4, 1, 0, 'pass', '{}'),
                       ('p', 'native', '2936049379', 9, 1, 5000, 'pass', '{}'),
                       ('p', 'csv', '101', 101, 1, 1000, 'pass', '{}'),
                       ('p', 'csv', '101-1', 101, 1, 1000, 'carry', '{}');
                INSERT INTO provider_events
                    (project_id, dataset_id, canonical_event_id, source_event_id,
                     semantic_profile, event_type, period_id, period_time_ms,
                     facets_json, provenance_json, frame_id, sync_method)
                VALUES ('p', 'native', 'event-9', '2936049379', 'databallpro', 'pass', 1, 5000, '{}', '{}', 100, 'nw'),
                       ('p', 'native', 'event-4', '2936049361', 'databallpro', 'pass', 1, 0, '{}', '{}', 0, 'nw'),
                       ('p', 'csv', 'aaaa-uuid', '101', 'databallpro', 'pass', 1, 1000, '{}', '{}', 25, 'csv_direct'),
                       ('p', 'csv', 'bbbb-uuid', '101-1', 'databallpro', 'carry', 1, 1000, '{}', '{}', 25, 'csv_direct'),
                       ('p', 'csv', 'cccc-uuid', 'csv-7', 'databallpro', 'shot', 1, 2000, '{}', '{}', 50, 'csv_direct'),
                       ('p', 'opaque', 'zzzz-uuid', 'provider-event', 'databallpro', 'pass', 1, 0, '{}', '{}', NULL, NULL);
                "#,
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(())
        })
        .unwrap();

        db.init_schema().unwrap();

        assert_eq!(recorded_versions(&db), known_versions());
        let rows = db
            .with_conn(|conn| {
                let mut statement = conn
                    .prepare(
                        "SELECT dataset_id, source_event_id, event_id, frame_id, sync_method
                           FROM provider_events
                          ORDER BY dataset_id, event_id",
                    )
                    .map_err(|error| AppError::Database(error.to_string()))?;
                let rows = statement
                    .query_map([], |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, i64>(2)?,
                            row.get::<_, Option<i64>>(3)?,
                            row.get::<_, Option<String>>(4)?,
                        ))
                    })
                    .map_err(|error| AppError::Database(error.to_string()))?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|error| AppError::Database(error.to_string()))?;
                Ok(rows)
            })
            .unwrap();
        let row = |dataset: &str,
                   source: &str,
                   event_id: i64,
                   frame: Option<i64>,
                   method: Option<&str>| {
            (
                dataset.to_string(),
                source.to_string(),
                event_id,
                frame,
                method.map(str::to_string),
            )
        };
        assert_eq!(
            rows,
            vec![
                // No raw row: the number in the source id.
                row("csv", "csv-7", 7, Some(50), Some("csv_direct")),
                // Two events exported under 101: the first keeps it.
                row("csv", "101", 101, Some(25), Some("csv_direct")),
                row("csv", "101-1", 102, Some(25), Some("csv_direct")),
                // The raw ordinal, which `event-<n>` repeated.
                row("native", "2936049361", 4, Some(0), Some("nw")),
                row("native", "2936049379", 9, Some(100), Some("nw")),
                // Nothing to go by: numbered from zero.
                row("opaque", "provider-event", 0, None, None),
            ]
        );
    }

    #[test]
    fn migrations_are_ordered_and_start_above_the_versions_already_taken() {
        let mut previous = FIRST_FREE_MIGRATION_VERSION - 1;
        assert!(previous >= BASELINE_SCHEMA_VERSION);
        for (version, _) in MIGRATIONS {
            assert!(
                *version > previous,
                "migration v{version} is out of order after v{previous}"
            );
            previous = *version;
        }
    }

    fn table_shape(db: &DuckDb, table: &str) -> Vec<(String, String, String)> {
        db.with_conn(|conn| {
            let mut statement = conn
                .prepare(
                    "SELECT column_name, data_type, is_nullable
                       FROM information_schema.columns
                      WHERE table_name = ?
                      ORDER BY ordinal_position",
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            let columns = statement
                .query_map([table], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
                .map_err(|error| AppError::Database(error.to_string()))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(columns)
        })
        .unwrap()
    }

    /// The ledger of a real project file held version 2 while its table was
    /// still keyed by text. The rekey has to reach such a file all the same.
    #[test]
    fn a_ledger_that_already_claims_a_later_version_does_not_block_the_rekey() {
        let db = setup_duckdb();
        let fresh = table_shape(&db, "provider_events");
        db.with_conn(|conn| {
            conn.execute_batch(LEGACY_PROVIDER_EVENTS)
                .map_err(|error| AppError::Database(error.to_string()))?;
            conn.execute_batch(
                "INSERT INTO schema_version (version) VALUES (2);
                 INSERT INTO provider_events
                     (project_id, dataset_id, canonical_event_id, source_event_id,
                      semantic_profile, event_type, period_id, period_time_ms,
                      facets_json, provenance_json)
                 VALUES ('p', 'd', 'event-12', 'raw', 'databallpro', 'pass', 1, 0, '{}', '{}');",
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(())
        })
        .unwrap();

        db.init_schema().unwrap();
        db.init_schema().unwrap();

        // The marker is recorded after the stale 2, once the table is rebuilt.
        assert_eq!(recorded_versions(&db), vec![BASELINE_SCHEMA_VERSION, 2, 3]);
        // The rebuilt table is the one a new database gets.
        assert_eq!(table_shape(&db, "provider_events"), fresh);
        let event_id: i64 = db
            .with_conn(|conn| {
                conn.query_row("SELECT event_id FROM provider_events", [], |row| row.get(0))
                    .map_err(|error| AppError::Database(error.to_string()))
            })
            .unwrap();
        assert_eq!(event_id, 12);
    }

    /// Gives `provider_tracking_frames` the key every project file had, and
    /// three rows in an order the key would not produce.
    fn key_player_rows(db: &DuckDb) {
        db.with_conn(|conn| {
            conn.execute_batch(
                "DROP TABLE provider_tracking_frames;
                 CREATE TABLE provider_tracking_frames (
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
                 INSERT INTO provider_tracking_frames
                 VALUES ('p', 'd', 2, 's-2', 80, 1, 40, 'p1', 'home', 1, TRUE, -50.5, 0.25),
                        ('p', 'd', 1, 's-1', 40, 1, 0, 'p2', 'away', NULL, FALSE, 12, -30.75),
                        ('p', 'd', 1, 's-1', 40, 1, 0, 'p1', 'home', 1, TRUE, -50, 0.5);",
            )
            .map_err(|error| AppError::Database(error.to_string()))
        })
        .unwrap();
    }

    /// Every player row as text, in the order the table stores them.
    fn player_rows(db: &DuckDb) -> Vec<String> {
        db.with_conn(|conn| {
            let mut statement = conn
                .prepare(
                    "SELECT CAST(player_row AS VARCHAR) FROM provider_tracking_frames AS player_row",
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            let rows = statement
                .query_map([], |row| row.get(0))
                .map_err(|error| AppError::Database(error.to_string()))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(rows)
        })
        .unwrap()
    }

    /// The table's identity, which a rebuild changes, and whether it has a key.
    fn player_table(db: &DuckDb) -> (i64, bool) {
        db.with_conn(|conn| {
            conn.query_row(
                "SELECT table_oid, has_primary_key FROM duckdb_tables()
                  WHERE table_name = 'provider_tracking_frames'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|error| AppError::Database(error.to_string()))
        })
        .unwrap()
    }

    /// The ledger claims a later version on purpose: the rebuild must go by the
    /// table and not by that number.
    #[test]
    fn player_rows_from_before_lose_their_key_and_nothing_else() {
        let db = setup_duckdb();
        let fresh = table_shape(&db, "provider_tracking_frames");
        assert!(!player_table(&db).1);
        key_player_rows(&db);
        db.with_conn(|conn| {
            conn.execute("INSERT INTO schema_version (version) VALUES (999)", [])
                .map_err(|error| AppError::Database(error.to_string()))
        })
        .unwrap();
        let before = player_rows(&db);
        assert_eq!(before.len(), 3);
        assert!(player_table(&db).1);

        db.init_schema().unwrap();

        let rebuilt = player_table(&db);
        assert!(!rebuilt.1);
        assert_eq!(player_rows(&db), before);
        assert_eq!(table_shape(&db, "provider_tracking_frames"), fresh);
        // A table without the key is left alone.
        db.init_schema().unwrap();
        assert_eq!(player_table(&db), rebuilt);
    }

    #[test]
    fn a_project_whose_player_rows_cannot_be_rebuilt_still_opens() {
        let db = setup_duckdb();
        key_player_rows(&db);
        let before = (player_rows(&db), player_table(&db));
        // The name the rebuild needs is taken, so it fails after it started.
        db.with_conn(|conn| {
            conn.execute_batch(
                "CREATE TABLE provider_tracking_frames_unkeyed (x INTEGER);
                 DELETE FROM schema_version WHERE version > 1;",
            )
            .map_err(|error| AppError::Database(error.to_string()))
        })
        .unwrap();

        db.init_schema().unwrap();

        assert_eq!((player_rows(&db), player_table(&db)), before);
        // The steps after it ran.
        assert_eq!(recorded_versions(&db), known_versions());

        // Once nothing is in the way, the next open finishes it.
        db.with_conn(|conn| {
            conn.execute_batch("DROP TABLE provider_tracking_frames_unkeyed;")
                .map_err(|error| AppError::Database(error.to_string()))
        })
        .unwrap();
        db.init_schema().unwrap();
        assert!(!player_table(&db).1);
        assert_eq!(player_rows(&db), before.0);
    }

    #[test]
    fn test_get_frame_at_timestamp_uses_normalized_time() {
        let db = setup_duckdb();

        let epoch_base = 1699725600.0;
        let frames = vec![make_frame(0, epoch_base), make_frame(1, epoch_base + 1.0)];

        stage_csv_import(&db, "p1", &frames);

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
        stage_csv_import(&db, "a", &[make_frame(0, 0.0)]);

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
    fn failed_connect_preserves_the_current_connection_and_recovery_wal() {
        let directory = tempfile::tempdir().unwrap();
        let current_path = directory.path().join("current.duckdb");
        let invalid_path = directory.path().join("blocked.duckdb");
        std::fs::create_dir(&invalid_path).unwrap();
        let wal_path = directory.path().join("blocked.duckdb.wal");
        std::fs::write(&wal_path, b"recovery data").unwrap();

        let db = DuckDb::new();
        db.connect(&current_path).unwrap();
        db.init_schema().unwrap();
        stage_csv_import(&db, "still-open", &[make_frame(0, 0.0)]);

        assert!(db.connect(&invalid_path).is_err());
        assert_eq!(
            db.connected_path().unwrap().as_deref(),
            Some(current_path.as_path())
        );
        assert!(
            wal_path.exists(),
            "a failed connect must never delete a WAL"
        );
        assert_eq!(
            db.get_all_imported_tracking_frames("still-open")
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn write_lease_blocks_project_switch_until_the_writer_finishes() {
        let directory = tempfile::tempdir().unwrap();
        let first = directory.path().join("first.duckdb");
        let second = directory.path().join("second.duckdb");
        let db = DuckDb::new();
        db.connect(&first).unwrap();

        let lease = db.begin_write_session_at(&first).unwrap();
        let error = db.connect(&second).unwrap_err();
        assert!(matches!(error, AppError::Validation(_)));
        assert_eq!(
            db.connected_path().unwrap().as_deref(),
            Some(first.as_path())
        );

        drop(lease);
        db.connect(&second).unwrap();
        assert_eq!(
            db.connected_path().unwrap().as_deref(),
            Some(second.as_path())
        );
    }
}
