//! SQLite database for annotations and project metadata
//!
//! Handles project CRUD, annotation storage, undo stack, and auto-save.
//! Uses WAL mode for crash recovery and concurrent access.
//!
//! Singleton pattern (mirrors `DuckDb` in `duckdb.rs`): the database is
//! managed by Tauri (`.manage(SqliteDb::new())`) and shared across all
//! commands/windows. Reopening the same path is a no-op so child windows
//! (e.g. Code Window) calling `open_project` after the main window already
//! opened the same project don't self-collide on the file lock on Windows.

use crate::error::{AppError, AppResult};
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Tracks the currently open database alongside its path, so `connect`
/// can short-circuit when asked to reopen the same file.
pub(super) struct ConnState {
    pub(super) path: PathBuf,
    pub(super) conn: Connection,
}

/// SQLite database wrapper for annotations and project data.
///
/// Singleton — registered as Tauri-managed state and shared across
/// commands. Use `with_conn` / `with_conn_mut` to access the underlying
/// connection.
pub struct SqliteDb {
    pub(super) inner: Mutex<Option<ConnState>>,
}

impl Default for SqliteDb {
    fn default() -> Self {
        Self {
            inner: Mutex::new(None),
        }
    }
}

impl SqliteDb {
    /// Create a new, uninitialized SQLite wrapper
    pub fn new() -> Self {
        Self::default()
    }

    /// Explicitly close the database connection for clean shutdown
    pub fn close(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            let _ = guard.take();
        }
    }

    /// Open a SQLite connection at `path`, replacing any existing connection
    /// to a different path. If the singleton is already connected to the
    /// same path, this is a no-op — the common case when a child window
    /// (e.g. Code Window) calls `open_project` for the project the main
    /// window already opened.
    ///
    /// Enables WAL journal mode + NORMAL synchronous (paired for the right
    /// durability/perf balance under WAL) and a 5-second busy timeout so
    /// brief contention doesn't surface as `SQLITE_BUSY`.
    pub fn connect(&self, path: impl AsRef<Path>) -> AppResult<()> {
        let path = path.as_ref();

        // Hold the lock for the entire connect sequence. Releasing between
        // drop-old and store-new used to leave a window where a concurrent
        // `with_conn` call would see `None` and surface "Database not
        // initialized" mid-swap.
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;

        // Fast path: already connected to this exact path → reuse.
        if let Some(state) = guard.as_ref() {
            if state.path == path {
                log::debug!("SqliteDb already connected to {:?}, reusing", path);
                return Ok(());
            }
        }

        let conn = Connection::open(path)?;

        // Enable WAL mode for crash recovery (NFR11, NFR12) and allow
        // concurrent readers alongside a writer. NORMAL synchronous is the
        // canonical pairing for WAL — full ACID without fsync per commit.
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        // Foreign keys are off by default in SQLite; we depend on them for
        // ON DELETE CASCADE between projects/annotations/undo_stack.
        conn.pragma_update(None, "foreign_keys", "ON")?;
        // 5s busy timeout — brief writer contention shouldn't surface as
        // SQLITE_BUSY to the caller.
        conn.busy_timeout(std::time::Duration::from_millis(5000))?;

        // Publish only after the replacement is fully configured. Any failure
        // above leaves the old project connection intact.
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

    /// Access the connection only when it belongs to the requested project.
    /// Commands carrying a project path use this to enforce the singleton's
    /// active-project invariant instead of separately probing the database file.
    pub fn with_conn_at<F, T>(&self, path: impl AsRef<Path>, f: F) -> AppResult<T>
    where
        F: FnOnce(&Connection) -> AppResult<T>,
    {
        let expected = path.as_ref();
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;

        match guard.as_ref() {
            Some(state) if state.path == expected => f(&state.conn),
            Some(state) => Err(AppError::Database(format!(
                "Database is connected to {}, not {}",
                state.path.display(),
                expected.display()
            ))),
            None => Err(AppError::Database("Database not initialized".to_string())),
        }
    }

    /// Write access to the connection. Required for `transaction()` because
    /// rusqlite needs `&mut Connection` to start a transaction.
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

    /// Initialize the database schema for projects and annotations.
    ///
    /// Uses a `schema_version` table for ordered, versioned migrations.
    /// Each migration runs at most once; subsequent calls are cheap
    /// (single `MAX(version)` lookup, no work). The migration list is
    /// strictly append-only — never edit an existing entry, only add new
    /// numbered entries.
    pub fn init_schema(&self) -> AppResult<()> {
        log::info!("SqliteDb::init_schema started");

        self.with_conn_mut(|conn| {
            // Bootstrap: schema_version is itself a migration, but we need
            // to read from it to decide which other migrations to run.
            // CREATE IF NOT EXISTS keeps this idempotent.
            conn.execute(
                r#"
                CREATE TABLE IF NOT EXISTS schema_version (
                    version INTEGER PRIMARY KEY,
                    applied_at TEXT NOT NULL
                );
                "#,
                [],
            )?;

            let current_version: i32 = conn
                .query_row(
                    "SELECT COALESCE(MAX(version), 0) FROM schema_version",
                    [],
                    |row| row.get(0),
                )?;

            let target_version = MIGRATIONS
                .last()
                .expect("MIGRATIONS must contain at least the base schema")
                .0;

            log::info!(
                "SqliteDb schema current_version={}, target={}",
                current_version,
                target_version
            );

            // Apply each pending migration inside its own transaction so
            // partial failures don't leave the schema_version table out
            // of sync with the actual schema.
            //
            // Legacy guard: pre-versioning installs (and intermediate
            // releases that recorded only v1–v4) may already have the
            // `notes` / `tags` / etc. columns from a prior
            // `pragma_table_info`-gated ALTER block that wasn't reflected
            // in schema_version. For each ALTER-style migration we check
            // if its target columns already exist; if yes we record the
            // version without re-running the SQL, which would otherwise
            // explode with `duplicate column name`.
            for (version, sql) in MIGRATIONS {
                if *version > current_version {
                    if migration_columns_already_present(conn, *version)? {
                        log::info!(
                            "SQLite migration v{} already satisfied (columns present) — recording",
                            version
                        );
                        conn.execute(
                            "INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (?1, ?2)",
                            rusqlite::params![version, now_iso8601()],
                        )?;
                        continue;
                    }
                    log::info!("Applying SQLite migration v{}", version);
                    let tx = conn.transaction()?;
                    tx.execute_batch(sql)?;
                    tx.execute(
                        "INSERT INTO schema_version (version, applied_at) VALUES (?1, ?2)",
                        rusqlite::params![version, now_iso8601()],
                    )?;
                    tx.commit()?;
                }
            }

            log::info!("SqliteDb::init_schema complete");
            Ok(())
        })
    }
}

/// Maps each ALTER-style migration to the column(s) it adds, so we can
/// detect which migrations a legacy (pre-versioning) DB has already
/// applied. v1–v4 only run `CREATE TABLE/INDEX IF NOT EXISTS`, so they
/// are always safe to re-run and don't need to appear here.
///
/// `&[(&str, &str)]` = list of `(table, column)` pairs that must ALL be
/// present for the version to count as applied. Multi-column migrations
/// (v8, v9) require every column — otherwise re-running the migration
/// would partially fail with `duplicate column name`.
const LEGACY_COLUMN_CHECKS: &[(i32, &[(&str, &str)])] = &[
    (5, &[("annotations", "notes")]),
    (6, &[("annotations", "tags")]),
    (7, &[("annotations", "clip_path")]),
    (
        8,
        &[("projects", "last_video_time"), ("projects", "last_zoom")],
    ),
    (
        9,
        &[
            ("projects", "description"),
            ("projects", "author"),
            ("projects", "keywords"),
        ],
    ),
    (10, &[("projects", "tracking_file_hash")]),
    (11, &[("projects", "drift_rate")]),
    (12, &[("projects", "tracking_epoch")]),
    (15, &[("projects", "ai_tracking_enabled")]),
    (17, &[("video_calibrations", "correspondences_json")]),
    (18, &[("video_calibrations", "confidence")]),
    (19, &[("video_calibrations", "source")]),
    (21, &[("projects", "tracking_import_version")]),
    (23, &[("annotations", "qualifiers")]),
    (24, &[("annotations", "team")]),
    (
        25,
        &[
            ("annotations", "live_start_ms"),
            ("annotations", "live_end_ms"),
        ],
    ),
];

/// Returns true if migration `version` is an ALTER-style migration whose
/// target columns are *all* already present on disk. Used by the migrator
/// to skip the SQL (which would fail with `duplicate column name`) and
/// just record the version in `schema_version`.
///
/// v1–v4 (table/index creation, all `IF NOT EXISTS`) and unknown
/// versions return false — they are safe to re-run as-is, so the gate
/// shouldn't divert them.
fn migration_columns_already_present(conn: &Connection, version: i32) -> AppResult<bool> {
    let Some((_, columns)) = LEGACY_COLUMN_CHECKS.iter().find(|(v, _)| *v == version) else {
        return Ok(false);
    };
    for (table, col) in *columns {
        let count: i32 = conn.query_row(
            "SELECT COUNT(*) FROM pragma_table_info(?1) WHERE name = ?2",
            rusqlite::params![table, col],
            |row| row.get(0),
        )?;
        if count == 0 {
            return Ok(false);
        }
    }
    Ok(true)
}

/// ISO-8601 UTC timestamp, e.g. `2024-05-08T12:34:56.789+00:00`.
fn now_iso8601() -> String {
    chrono::Utc::now().to_rfc3339()
}

/// Numbered, ordered SQL migrations.
///
/// CRITICAL: append-only. Existing entries MUST NOT be edited; that would
/// silently desync deployed databases (which only run migrations newer
/// than their stored `MAX(version)`). To change schema, add a new entry
/// at the end.
///
/// Migrations 1-4 establish the base schema (projects, annotations,
/// undo_stack, auto_save) plus required indexes. Migrations 5-13 mirror
/// the previous `pragma_table_info`-gated `ALTER TABLE` blocks; each one
/// preserves the same intent and column definition as the corresponding
/// pre-existing migration.
///
/// After `init_schema` runs to the latest version, the resulting schema
/// is byte-equivalent (modulo column order — SQLite preserves declaration
/// order, and we declare columns base-then-altered just like before) to
/// what an existing on-disk database has after going through the legacy
/// `init_schema`.
const MIGRATIONS: &[(i32, &str)] = &[
    // v1 — projects table (base columns; metadata/state columns added later)
    (
        1,
        r#"
        CREATE TABLE IF NOT EXISTS projects (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            video_path TEXT NOT NULL,
            scheme_path TEXT,
            sync_offset_ms INTEGER DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        "#,
    ),
    // v2 — annotations table (notes/tags/clip_path added later)
    (
        2,
        r#"
        CREATE TABLE IF NOT EXISTS annotations (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            category TEXT NOT NULL,
            subcategory TEXT,
            label TEXT,
            start_frame INTEGER NOT NULL,
            end_frame INTEGER,
            coder_id TEXT NOT NULL,
            scheme_version TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        "#,
    ),
    // v3 — undo stack and auto-save tables
    (
        3,
        r#"
        CREATE TABLE IF NOT EXISTS undo_stack (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            action_type TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS auto_save (
            project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
            last_save_at TEXT NOT NULL,
            session_start_at TEXT NOT NULL
        );
        "#,
    ),
    // v4 — query indexes
    (
        4,
        r#"
        CREATE INDEX IF NOT EXISTS idx_annotations_project ON annotations(project_id);
        CREATE INDEX IF NOT EXISTS idx_annotations_frames ON annotations(start_frame, end_frame);
        CREATE INDEX IF NOT EXISTS idx_undo_stack_project ON undo_stack(project_id);
        "#,
    ),
    // v5 — annotations.notes (was added via legacy ALTER)
    (5, "ALTER TABLE annotations ADD COLUMN notes TEXT;"),
    // v6 — annotations.tags
    (6, "ALTER TABLE annotations ADD COLUMN tags TEXT;"),
    // v7 — annotations.clip_path (auto-clipped video segments)
    (7, "ALTER TABLE annotations ADD COLUMN clip_path TEXT;"),
    // v8 — projects state: last_video_time + last_zoom (Story 6-1)
    (
        8,
        r#"
        ALTER TABLE projects ADD COLUMN last_video_time REAL DEFAULT 0.0;
        ALTER TABLE projects ADD COLUMN last_zoom REAL DEFAULT 20.0;
        "#,
    ),
    // v9 — projects metadata: description/author/keywords (Story 6-4)
    //
    // Legacy order matches the original `init_schema`: description first,
    // then author, then keywords. Preserves on-disk column ordering for
    // databases that ran the legacy migration.
    (
        9,
        r#"
        ALTER TABLE projects ADD COLUMN description TEXT;
        ALTER TABLE projects ADD COLUMN author TEXT;
        ALTER TABLE projects ADD COLUMN keywords TEXT;
        "#,
    ),
    // v10 — projects.tracking_file_hash (Story 6-5 import-skip optimization)
    (
        10,
        "ALTER TABLE projects ADD COLUMN tracking_file_hash TEXT;",
    ),
    // v11 — projects.drift_rate (sync drift correction)
    (
        11,
        "ALTER TABLE projects ADD COLUMN drift_rate REAL DEFAULT 1.0;",
    ),
    // v12 — projects.tracking_epoch (timestamp normalization)
    (
        12,
        "ALTER TABLE projects ADD COLUMN tracking_epoch REAL DEFAULT 0.0;",
    ),
    // v13 — vfx_effects table (E2-γ.4 telestration persistence). One row per
    // user-drawn arrow / text / zone, scoped by clip. `clip_path` was the
    // clip's absolute path; it is now the clip's key — its path relative to
    // the project folder, see `commands::vfx` — with no migration, so rows an
    // earlier build wrote for in-project clips are no longer read. Payload is
    // opaque JSON so the VfxEffect schema can evolve in v2.1 without a schema
    // migration.
    (
        13,
        r#"
        CREATE TABLE IF NOT EXISTS vfx_effects (
            id TEXT PRIMARY KEY,
            clip_path TEXT NOT NULL,
            kind TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_vfx_effects_clip ON vfx_effects(clip_path);
        "#,
    ),
    // v14 — video_calibrations table (Epic 4 Sprint 2). Per (project, video,
    // segment) homography for the AI tracker. segment_idx defaults to 0 in
    // the MVP; the column is reserved for v2.1 per-segment calibration when
    // scene_cut is upgraded from "warn-only" to actual segmentation.
    (
        14,
        r#"
        CREATE TABLE IF NOT EXISTS video_calibrations (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            video_id TEXT NOT NULL,
            segment_idx INTEGER NOT NULL DEFAULT 0,
            points_pixel_json TEXT NOT NULL,
            homography_json TEXT NOT NULL,
            inverse_homography_json TEXT NOT NULL,
            field_corners_json TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(project_id, video_id, segment_idx)
        );
        CREATE INDEX IF NOT EXISTS idx_video_calibrations_lookup
            ON video_calibrations(project_id, video_id, segment_idx);
        "#,
    ),
    // v15 — projects.ai_tracking_enabled flag.
    (
        15,
        "ALTER TABLE projects ADD COLUMN ai_tracking_enabled INTEGER DEFAULT 0;",
    ),
    // v16 — time-keyed calibration keyframes (moving-camera support). Each
    // (project, video) now holds N calibrations at different `time_ms`; the
    // homography at an arbitrary time is interpolated between the bracketing
    // keyframes (4-corner pixel lerp). Rebuild the table to swap the UNIQUE key
    // from segment_idx → time_ms; existing rows become the t=0 keyframe.
    (
        16,
        r#"
        CREATE TABLE video_calibrations_v16 (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            video_id TEXT NOT NULL,
            segment_idx INTEGER NOT NULL DEFAULT 0,
            time_ms INTEGER NOT NULL DEFAULT 0,
            points_pixel_json TEXT NOT NULL,
            homography_json TEXT NOT NULL,
            inverse_homography_json TEXT NOT NULL,
            field_corners_json TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(project_id, video_id, time_ms)
        );
        INSERT INTO video_calibrations_v16
            (id, project_id, video_id, segment_idx, time_ms,
             points_pixel_json, homography_json, inverse_homography_json,
             field_corners_json, created_at)
        SELECT id, project_id, video_id, segment_idx, 0,
               points_pixel_json, homography_json, inverse_homography_json,
               field_corners_json, created_at
        FROM video_calibrations;
        DROP TABLE video_calibrations;
        ALTER TABLE video_calibrations_v16 RENAME TO video_calibrations;
        CREATE INDEX IF NOT EXISTS idx_video_calibrations_lookup
            ON video_calibrations(project_id, video_id, time_ms);
        "#,
    ),
    // v17 — persist the (pixel, field) correspondences a calibration was solved
    // from. Lets the inline editor redraw + drag the exact reference points the
    // user / auto-map placed instead of only the four reprojected pitch corners.
    // Nullable: legacy rows (and interpolated results) synthesize the four
    // field_corners ↔ points_pixel pairs as a fallback.
    (
        17,
        "ALTER TABLE video_calibrations ADD COLUMN correspondences_json TEXT;",
    ),
    // v18 — per-keyframe auto-calibration confidence (0..1). Lets the keyframe
    // list flag low-confidence auto keyframes as "consider manual correction"
    // (LiveTag-style) instead of silently trusting them. NULL = manual keyframe.
    (
        18,
        "ALTER TABLE video_calibrations ADD COLUMN confidence REAL;",
    ),
    // v19 — calibration source: NULL/'keyframe' = a user/auto sparse keyframe
    // (shown in the keyframe list, interpolated between); 'auto_track' = one row
    // of the dense per-frame field-tracking pass (hidden from the list; the
    // overlay reads the nearest one exactly, no interpolation). Lets per-frame
    // tracking and manual keyframes coexist in one table without the 100s of
    // track rows flooding the keyframe UI.
    (19, "ALTER TABLE video_calibrations ADD COLUMN source TEXT;"),
    // v20 — vfx_holds: per-clip freeze-frame hold segments (telestration
    // presentation timeline). One JSON blob per clip — the segment list is
    // small and always read/written whole, so per-row granularity would only
    // add churn. Payload shape is versioned on the TypeScript side.
    // `clip_path` holds the same clip key as `vfx_effects`.
    (
        20,
        r#"
        CREATE TABLE IF NOT EXISTS vfx_holds (
            clip_path TEXT PRIMARY KEY,
            payload_json TEXT NOT NULL,
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        "#,
    ),
    // v21 — version the provider tracking importer independently from the
    // source-file hash. A parser/storage fix can now force a safe rebuild of
    // an unchanged CSV instead of permanently accepting stale partial data.
    (
        21,
        "ALTER TABLE projects ADD COLUMN tracking_import_version INTEGER DEFAULT 0;",
    ),
    // v22 — effect ids are only unique inside a clip. Rebuild the table so
    // two clips may safely contain independently-generated identical ids,
    // and every update/delete can be scoped by (clip_path, id).
    (
        22,
        r#"
        DROP INDEX IF EXISTS idx_vfx_effects_clip;
        CREATE TABLE vfx_effects_v22 (
            clip_path TEXT NOT NULL,
            id TEXT NOT NULL,
            kind TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (clip_path, id)
        );
        INSERT INTO vfx_effects_v22
            (clip_path, id, kind, payload_json, created_at)
        SELECT clip_path, id, kind, payload_json, created_at
        FROM vfx_effects;
        DROP TABLE vfx_effects;
        ALTER TABLE vfx_effects_v22 RENAME TO vfx_effects;
        CREATE INDEX idx_vfx_effects_clip ON vfx_effects(clip_path);
        "#,
    ),
    // v23 — annotation qualifiers: Sportscode-style descriptors, each a text
    // with an optional group, as a JSON array beside the annotation's tag.
    // `tags` (v6) never had a reader or writer beyond `[]`; any string it does
    // hold becomes a qualifier without group, and the column is left unused.
    (
        23,
        r#"
        ALTER TABLE annotations ADD COLUMN qualifiers TEXT;
        UPDATE annotations
        SET qualifiers = (
            SELECT json_group_array(json_object('group', NULL, 'text', trim(value)))
            FROM json_each(annotations.tags)
            WHERE json_each.type = 'text' AND trim(value) <> ''
        )
        WHERE json_valid(tags) AND json_type(tags) = 'array';
        "#,
    ),
    // v24 — the team an annotation belongs to, as its side: `home`, `away`,
    // or NULL for none. Never a team name; names come from the dataset.
    (
        24,
        "ALTER TABLE annotations ADD COLUMN team TEXT CHECK (team IN ('home', 'away'));",
    ),
    // Live boundaries remain on the recorded clock until the completed
    // video's presentation index is available, even across a project close.
    (
        25,
        "ALTER TABLE annotations ADD COLUMN live_start_ms INTEGER;
          ALTER TABLE annotations ADD COLUMN live_end_ms INTEGER;",
    ),
];

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    /// Helper: open a fresh, schema-initialized SqliteDb at `path`.
    fn setup_sqlite(path: &Path) -> SqliteDb {
        let db = SqliteDb::new();
        db.connect(path).unwrap();
        db.init_schema().unwrap();
        db
    }

    #[test]
    fn with_conn_at_rejects_a_different_project_database() {
        let first = tempdir().unwrap();
        let second = tempdir().unwrap();
        let first_path = first.path().join("project.sqlite");
        let db = setup_sqlite(&first_path);

        let error = db
            .with_conn_at(second.path().join("project.sqlite"), |_| Ok(()))
            .unwrap_err();
        assert!(matches!(error, AppError::Database(_)));
        assert!(error.to_string().contains("not"));
    }

    #[test]
    fn test_schema_has_tracking_epoch_column() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("test.sqlite");
        let db = setup_sqlite(&db_path);

        // Insert a project and verify tracking_epoch defaults to 0.0
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO projects (id, name, video_path, created_at, updated_at) VALUES ('p1', 'Test', '/v.mp4', '2024', '2024')",
                [],
            )?;
            Ok(())
        })
        .unwrap();

        let epoch: f64 = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT COALESCE(tracking_epoch, 0.0) FROM projects WHERE id = 'p1'",
                    [],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))
            })
            .unwrap();

        assert!((epoch - 0.0).abs() < 0.001);
    }

    #[test]
    fn test_schema_has_tracking_import_version_column() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("test.sqlite");
        let db = setup_sqlite(&db_path);

        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO projects (id, name, video_path, created_at, updated_at)
                 VALUES ('p1', 'Test', '/v.mp4', '2024', '2024')",
                [],
            )?;
            let version: i64 = conn.query_row(
                "SELECT tracking_import_version FROM projects WHERE id = 'p1'",
                [],
                |row| row.get(0),
            )?;
            assert_eq!(version, 0);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn test_vfx_effect_identity_is_scoped_to_clip() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("test.sqlite");
        let db = setup_sqlite(&db_path);

        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO vfx_effects (clip_path, id, kind, payload_json)
                 VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params!["/a.mp4", "same", "arrow", "{}"],
            )?;
            conn.execute(
                "INSERT INTO vfx_effects (clip_path, id, kind, payload_json)
                 VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params!["/b.mp4", "same", "arrow", "{}"],
            )?;
            let count: i64 =
                conn.query_row("SELECT COUNT(*) FROM vfx_effects", [], |row| row.get(0))?;
            assert_eq!(count, 2);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn test_migration_applies_in_order_on_old_db() {
        // Simulate an "old install": database file with no schema_version
        // table. init_schema must apply every migration in order from v1
        // and leave the same final schema as a fresh install.
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("test.sqlite");

        // Create an empty database file without schema_version. This is
        // the worst case — older code paths created tables ad-hoc; the
        // versioned migrator bootstraps schema_version as v0 and then
        // runs every migration from v1 forward. CREATE TABLE IF NOT
        // EXISTS / ALTER TABLE ADD COLUMN inside each migration is what
        // makes that safe even when partial schema already exists in
        // genuinely-old databases.
        {
            let conn = Connection::open(&db_path).unwrap();
            // Just touch the file — no tables. Forces the migrator
            // through the full v1..vN path.
            conn.execute_batch("SELECT 1;").unwrap();
        }

        // First open: applies all migrations.
        let db = setup_sqlite(&db_path);

        // schema_version should now be at the highest migration.
        let target_version = MIGRATIONS.last().map(|(v, _)| *v).unwrap();
        let stored: i32 = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT COALESCE(MAX(version), 0) FROM schema_version",
                    [],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))
            })
            .unwrap();
        assert_eq!(
            stored, target_version,
            "all migrations should apply on first init_schema"
        );

        // Subsequent init_schema calls must be no-ops (idempotent).
        // We detect this by counting rows in schema_version: if any
        // migration ran twice, we'd have duplicate rows (PRIMARY KEY
        // would actually reject that — making the test even sharper).
        let row_count_before: i32 = db
            .with_conn(|conn| {
                conn.query_row("SELECT COUNT(*) FROM schema_version", [], |row| row.get(0))
                    .map_err(|e| AppError::Database(e.to_string()))
            })
            .unwrap();
        db.init_schema().unwrap();
        db.init_schema().unwrap();
        let row_count_after: i32 = db
            .with_conn(|conn| {
                conn.query_row("SELECT COUNT(*) FROM schema_version", [], |row| row.get(0))
                    .map_err(|e| AppError::Database(e.to_string()))
            })
            .unwrap();
        assert_eq!(
            row_count_before, row_count_after,
            "init_schema must be idempotent — repeated calls must not re-run migrations"
        );

        // Insert a project and verify tracking_epoch (added by the latest
        // migration) is queryable with the documented default.
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO projects (id, name, video_path) VALUES ('p1', 'Migrated', '/v.mp4')",
                [],
            )?;
            Ok(())
        })
        .unwrap();

        let epoch: f64 = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT COALESCE(tracking_epoch, 0.0) FROM projects WHERE id = 'p1'",
                    [],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))
            })
            .unwrap();
        assert!((epoch - 0.0).abs() < 0.001);

        // And it should be writable.
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE projects SET tracking_epoch = 1699725600.0 WHERE id = 'p1'",
                [],
            )?;
            Ok(())
        })
        .unwrap();

        let epoch: f64 = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT tracking_epoch FROM projects WHERE id = 'p1'",
                    [],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))
            })
            .unwrap();
        assert!((epoch - 1699725600.0).abs() < 0.001);
    }

    #[test]
    fn test_sync_offset_stores_as_f64() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("test.sqlite");
        let db = setup_sqlite(&db_path);

        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO projects (id, name, video_path, created_at, updated_at) VALUES ('p1', 'Test', '/v.mp4', '2024', '2024')",
                [],
            )?;
            Ok(())
        })
        .unwrap();

        // Store a large sync offset that would overflow i32 ms
        let large_offset_ms: f64 = 1_699_725_570_000.0; // ~1.7 trillion ms
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE projects SET sync_offset_ms = ?1 WHERE id = 'p1'",
                rusqlite::params![large_offset_ms],
            )?;
            Ok(())
        })
        .unwrap();

        let loaded: f64 = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT sync_offset_ms FROM projects WHERE id = 'p1'",
                    [],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))
            })
            .unwrap();

        assert!(
            (loaded - large_offset_ms).abs() < 1.0,
            "Large offset should round-trip correctly: expected {}, got {}",
            large_offset_ms,
            loaded
        );
    }

    #[test]
    fn test_reconnect_same_path_is_noop() {
        // Mirrors the DuckDb regression test: child windows reopening the
        // same project must not self-collide on the file lock.
        let dir = tempdir().unwrap();
        let path = dir.path().join("regression.sqlite");

        let db = SqliteDb::new();
        db.connect(&path).unwrap();
        db.init_schema().unwrap();

        // Second connect to the same path must succeed (no-op).
        db.connect(&path)
            .expect("second connect to same path must succeed (regression)");
        db.init_schema()
            .expect("schema init after reconnect must succeed");
    }

    #[test]
    fn v23_turns_legacy_tags_into_ungrouped_qualifiers() {
        let dir = tempdir().unwrap();
        let db = setup_sqlite(&dir.path().join("tags.sqlite"));
        // Back to v22: no qualifiers column (nor v24's team), and rows whose
        // tags hold strings, nothing, NULL or something that is not JSON.
        db.with_conn(|conn| {
            conn.execute_batch(
                r#"
                ALTER TABLE annotations DROP COLUMN team;
                ALTER TABLE annotations DROP COLUMN qualifiers;
                DELETE FROM schema_version WHERE version >= 23;
                INSERT INTO projects (id, name, video_path) VALUES ('p', 'Match', 'match.mp4');
                INSERT INTO annotations
                    (id, project_id, category, label, start_frame, coder_id, scheme_version, tags)
                VALUES
                    ('strings', 'p', 'Attack', 'Pass', 1, 'user', 'v', '["aux", " ", 5, " Won "]'),
                    ('empty', 'p', 'Attack', 'Pass', 2, 'user', 'v', '[]'),
                    ('null', 'p', 'Attack', 'Pass', 3, 'user', 'v', NULL),
                    ('broken', 'p', 'Attack', 'Pass', 4, 'user', 'v', 'not-json');
                "#,
            )
            .map_err(|e| AppError::Database(e.to_string()))
        })
        .unwrap();

        db.init_schema().unwrap();

        let rows: Vec<(String, Option<String>)> = db
            .with_conn(|conn| {
                let mut statement = conn
                    .prepare("SELECT id, qualifiers FROM annotations ORDER BY start_frame")
                    .map_err(|e| AppError::Database(e.to_string()))?;
                let rows = statement
                    .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                    .map_err(|e| AppError::Database(e.to_string()))?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| AppError::Database(e.to_string()))?;
                Ok(rows)
            })
            .unwrap();
        assert_eq!(
            rows,
            vec![
                (
                    "strings".to_string(),
                    Some(
                        r#"[{"group":null,"text":"aux"},{"group":null,"text":"Won"}]"#.to_string()
                    )
                ),
                ("empty".to_string(), Some("[]".to_string())),
                ("null".to_string(), None),
                ("broken".to_string(), None),
            ]
        );
    }

    #[test]
    fn v24_adds_a_team_that_is_home_away_or_none() {
        let dir = tempdir().unwrap();
        let db = setup_sqlite(&dir.path().join("team.sqlite"));
        // Back to v23: an annotation from before teams existed.
        db.with_conn(|conn| {
            conn.execute_batch(
                r#"
                ALTER TABLE annotations DROP COLUMN team;
                DELETE FROM schema_version WHERE version >= 24;
                INSERT INTO projects (id, name, video_path) VALUES ('p', 'Match', 'match.mp4');
                INSERT INTO annotations
                    (id, project_id, category, label, start_frame, coder_id, scheme_version)
                VALUES ('old', 'p', 'Attack', 'Pass', 1, 'user', 'v');
                "#,
            )
            .map_err(|e| AppError::Database(e.to_string()))
        })
        .unwrap();

        db.init_schema().unwrap();

        db.with_conn(|conn| {
            let old: Option<String> = conn
                .query_row("SELECT team FROM annotations WHERE id = 'old'", [], |row| {
                    row.get(0)
                })
                .map_err(|e| AppError::Database(e.to_string()))?;
            assert_eq!(old, None);
            let insert = |id: &str, team: &str| {
                conn.execute(
                    "INSERT INTO annotations
                        (id, project_id, category, label, start_frame, coder_id, scheme_version, team)
                     VALUES (?1, 'p', 'Attack', 'Pass', 1, 'user', 'v', ?2)",
                    rusqlite::params![id, team],
                )
            };
            assert!(insert("home", "home").is_ok());
            assert!(insert("away", "away").is_ok());
            assert!(insert("name", "Ajax").is_err());
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn v25_preserves_file_tags_and_keeps_live_times_across_reopens() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("live.sqlite");
        let db = setup_sqlite(&path);
        db.with_conn(|conn| {
            conn.execute_batch(
                "ALTER TABLE annotations DROP COLUMN live_start_ms;
                 ALTER TABLE annotations DROP COLUMN live_end_ms;
                 DELETE FROM schema_version WHERE version = 25;
                 INSERT INTO projects (id, name, video_path) VALUES ('p', 'Match', 'match.mp4');
                 INSERT INTO annotations
                     (id, project_id, category, label, start_frame, coder_id, scheme_version)
                 VALUES ('old', 'p', 'Attack', 'Pass', 12, 'user', 'v');",
            )
            .map_err(|e| AppError::Database(e.to_string()))
        })
        .unwrap();
        db.init_schema().unwrap();
        db.with_conn(|conn| {
            let count = conn.execute(
                "INSERT INTO annotations (id, project_id, category, label, start_frame, coder_id, scheme_version, live_start_ms, live_end_ms)
                 SELECT 'new', project_id, category, label, 1500, coder_id, scheme_version, 60000, 61000
                 FROM annotations WHERE start_frame = 12 AND live_start_ms IS NULL AND live_end_ms IS NULL", []
            ).unwrap();
            assert_eq!(count, 1);
            Ok(())
        }).unwrap();
        drop(db);
        setup_sqlite(&path)
            .with_conn(|conn| {
                let times: (i64, i64) = conn
                    .query_row(
                        "SELECT live_start_ms, live_end_ms FROM annotations WHERE id = 'new'",
                        [],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .unwrap();
                assert_eq!(times, (60000, 61000));
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn test_legacy_db_with_all_columns_backfills_schema_version() {
        // Regression for: legacy install (pre-versioned-migrator) has the
        // full schema — including `annotations.notes` — but no
        // schema_version table. The old migrator re-ran v5's bare
        // `ALTER TABLE annotations ADD COLUMN notes` and crashed with
        // "duplicate column name: notes", which aborted open_project and
        // surfaced as a toast on Recent-Projects clicks.
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("legacy.sqlite");

        // Hand-craft a legacy DB: every column the latest schema needs,
        // but no schema_version table at all.
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE projects (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    video_path TEXT NOT NULL,
                    scheme_path TEXT,
                    sync_offset_ms INTEGER DEFAULT 0,
                    created_at TEXT NOT NULL DEFAULT (datetime('now')),
                    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                    last_video_time REAL DEFAULT 0.0,
                    last_zoom REAL DEFAULT 20.0,
                    description TEXT,
                    author TEXT,
                    keywords TEXT,
                    tracking_file_hash TEXT,
                    drift_rate REAL DEFAULT 1.0,
                    tracking_epoch REAL DEFAULT 0.0
                );
                CREATE TABLE annotations (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    category TEXT NOT NULL,
                    subcategory TEXT,
                    label TEXT,
                    start_frame INTEGER NOT NULL,
                    end_frame INTEGER,
                    coder_id TEXT NOT NULL,
                    scheme_version TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT (datetime('now')),
                    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                    notes TEXT,
                    tags TEXT,
                    clip_path TEXT
                );
                CREATE TABLE undo_stack (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    action_type TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE TABLE auto_save (
                    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
                    last_save_at TEXT NOT NULL,
                    session_start_at TEXT NOT NULL
                );
                "#,
            )
            .unwrap();
        }

        // init_schema must succeed without re-running v5's ALTER.
        let db = SqliteDb::new();
        db.connect(&db_path).unwrap();
        db.init_schema()
            .expect("legacy DB with notes column must not trip duplicate-column ALTER");

        // schema_version should now be backfilled to the latest known
        // migration so subsequent opens are no-ops.
        let target_version = MIGRATIONS.last().map(|(v, _)| *v).unwrap();
        let stored: i32 = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT COALESCE(MAX(version), 0) FROM schema_version",
                    [],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))
            })
            .unwrap();
        assert_eq!(
            stored, target_version,
            "legacy DB with full schema should be backfilled to latest version"
        );

        // Re-opening should remain a no-op.
        db.init_schema()
            .expect("second init_schema on backfilled legacy DB must succeed");
    }

    #[test]
    fn test_legacy_db_with_v1_to_v4_recorded_and_notes_present() {
        // Real-world regression seen in the field (log: current_version=4,
        // then v5 ALTER explodes with `duplicate column name: notes`).
        //
        // An intermediate release wrote schema_version rows for v1..v4
        // but the `annotations` table already had `notes`/`tags`/etc.
        // from a still-earlier code path that hadn't been re-recorded.
        // The migrator must detect the column already exists and skip
        // the bare ADD COLUMN.
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("v4-and-notes.sqlite");

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE schema_version (
                    version INTEGER PRIMARY KEY,
                    applied_at TEXT NOT NULL
                );
                INSERT INTO schema_version (version, applied_at) VALUES
                    (1, '2024-01-01'),
                    (2, '2024-01-01'),
                    (3, '2024-01-01'),
                    (4, '2024-01-01');
                CREATE TABLE projects (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    video_path TEXT NOT NULL,
                    scheme_path TEXT,
                    sync_offset_ms INTEGER DEFAULT 0,
                    created_at TEXT NOT NULL DEFAULT (datetime('now')),
                    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE TABLE annotations (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    category TEXT NOT NULL,
                    subcategory TEXT,
                    label TEXT,
                    start_frame INTEGER NOT NULL,
                    end_frame INTEGER,
                    coder_id TEXT NOT NULL,
                    scheme_version TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT (datetime('now')),
                    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                    notes TEXT,
                    tags TEXT,
                    clip_path TEXT
                );
                CREATE TABLE undo_stack (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    project_id TEXT NOT NULL,
                    action_type TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE TABLE auto_save (
                    project_id TEXT PRIMARY KEY,
                    last_save_at TEXT NOT NULL,
                    session_start_at TEXT NOT NULL
                );
                "#,
            )
            .unwrap();
        }

        let db = SqliteDb::new();
        db.connect(&db_path).unwrap();
        db.init_schema().expect(
            "v4-recorded DB with pre-existing notes column must not trip duplicate-column ALTER",
        );

        let target_version = MIGRATIONS.last().map(|(v, _)| *v).unwrap();
        let stored: i32 = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT COALESCE(MAX(version), 0) FROM schema_version",
                    [],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))
            })
            .unwrap();
        assert_eq!(stored, target_version);

        // tracking_epoch (v12, never present before) must have been
        // actually added by the migrator — confirming the gate skipped
        // only the duplicate ones, not legitimately-pending ones.
        let has_tracking_epoch: i32 = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM pragma_table_info('projects') WHERE name = 'tracking_epoch'",
                    [],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))
            })
            .unwrap();
        assert_eq!(has_tracking_epoch, 1);
    }

    #[test]
    fn test_legacy_db_partial_columns_resumes_migrations() {
        // Less common but worth covering: a legacy DB that has, e.g.,
        // notes/tags/clip_path/last_video_time/last_zoom but stopped at
        // v8 (no description column). The backfill should claim v8 and
        // let the migrator pick up from v9 onward without re-adding
        // last_video_time.
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("partial-legacy.sqlite");

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE projects (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    video_path TEXT NOT NULL,
                    scheme_path TEXT,
                    sync_offset_ms INTEGER DEFAULT 0,
                    created_at TEXT NOT NULL DEFAULT (datetime('now')),
                    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                    last_video_time REAL DEFAULT 0.0,
                    last_zoom REAL DEFAULT 20.0
                );
                CREATE TABLE annotations (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    category TEXT NOT NULL,
                    subcategory TEXT,
                    label TEXT,
                    start_frame INTEGER NOT NULL,
                    end_frame INTEGER,
                    coder_id TEXT NOT NULL,
                    scheme_version TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT (datetime('now')),
                    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                    notes TEXT,
                    tags TEXT,
                    clip_path TEXT
                );
                CREATE TABLE undo_stack (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    project_id TEXT NOT NULL,
                    action_type TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE TABLE auto_save (
                    project_id TEXT PRIMARY KEY,
                    last_save_at TEXT NOT NULL,
                    session_start_at TEXT NOT NULL
                );
                "#,
            )
            .unwrap();
        }

        let db = SqliteDb::new();
        db.connect(&db_path).unwrap();
        db.init_schema()
            .expect("partial legacy DB must not trip duplicate-column ALTER on v8");

        // After init, projects should have description (v9) and
        // tracking_epoch (v12) — the new migrator picked up where the
        // legacy install left off.
        let has_description: i32 = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM pragma_table_info('projects') WHERE name = 'description'",
                    [],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))
            })
            .unwrap();
        assert_eq!(has_description, 1, "v9 should have added description");

        let target_version = MIGRATIONS.last().map(|(v, _)| *v).unwrap();
        let stored: i32 = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT COALESCE(MAX(version), 0) FROM schema_version",
                    [],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))
            })
            .unwrap();
        assert_eq!(stored, target_version);
    }

    #[test]
    fn test_connect_switches_to_different_path() {
        // Switching projects within a session: drop the old connection
        // and open a fresh one, with no data leakage between databases.
        let dir = tempdir().unwrap();
        let path_a = dir.path().join("project_a.sqlite");
        let path_b = dir.path().join("project_b.sqlite");

        let db = SqliteDb::new();
        db.connect(&path_a).unwrap();
        db.init_schema().unwrap();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO projects (id, name, video_path) VALUES ('a', 'A', '/v.mp4')",
                [],
            )?;
            Ok(())
        })
        .unwrap();

        // Switch to a different file. Project 'a' must NOT be visible
        // in B.
        db.connect(&path_b).unwrap();
        db.init_schema().unwrap();
        let count: i32 = db
            .with_conn(|conn| {
                conn.query_row("SELECT COUNT(*) FROM projects", [], |row| row.get(0))
                    .map_err(|e| AppError::Database(e.to_string()))
            })
            .unwrap();
        assert_eq!(
            count, 0,
            "switching paths must isolate data; got {} rows in fresh DB",
            count
        );
    }

    #[test]
    fn failed_connect_preserves_the_current_project() {
        let directory = tempdir().unwrap();
        let current_path = directory.path().join("current.sqlite");
        let invalid_path = directory.path().join("not-a-database");
        std::fs::create_dir(&invalid_path).unwrap();
        let db = setup_sqlite(&current_path);
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO projects (id, name, video_path) VALUES ('kept', 'Kept', '/v.mp4')",
                [],
            )?;
            Ok(())
        })
        .unwrap();

        assert!(db.connect(&invalid_path).is_err());
        assert_eq!(
            db.connected_path().unwrap().as_deref(),
            Some(current_path.as_path())
        );
        let count: i64 = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM projects WHERE id = 'kept'",
                    [],
                    |row| row.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(count, 1);
    }
}
