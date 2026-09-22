//! Project commands
//!
//! Tauri commands for project creation and management.

use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

use crate::commands::blocking;
use crate::db::{commit_project_session, DuckDb, SqliteDb};
use crate::error::{AppError, AppResult};
use crate::models::{CreateProjectInput, Project};
use crate::utils::path::{validate_parent_path, validate_path};

/// Marker file name to identify research project folders
const PROJECT_MARKER: &str = ".research-project";

use tauri::{AppHandle, Manager};

const PROJECT_COLUMNS: &str = "SELECT id, name, video_path, scheme_path, sync_offset_ms,
            COALESCE(drift_rate, 1.0), created_at, updated_at,
            COALESCE(last_video_time, 0.0), COALESCE(last_zoom, 20.0),
            author, description, keywords, COALESCE(tracking_epoch, 0.0)
     FROM projects";

/// The project id recorded in a directory's marker file, when it holds one.
///
/// `create_project` writes the new project's UUID into `.research-project`, so
/// the marker is the authoritative answer to "which row in `projects` does this
/// directory mean". That question used to have no answer: creating a project on
/// top of an existing one inserted a SECOND row, and every read took whichever
/// row SQLite happened to return first while every write hit both. The guard in
/// `create_project_blocking` stops new databases from getting into that state;
/// this resolves the ones already in it.
///
/// Returns `None` for a marker that is empty or not a UUID — directories from
/// before the marker carried an id. Callers fall back to the oldest row.
fn marker_project_id(project_dir: &Path) -> Option<String> {
    let raw = fs::read_to_string(project_dir.join(PROJECT_MARKER)).ok()?;
    let id = raw.trim();
    Uuid::parse_str(id).ok()?;
    Some(id.to_string())
}

/// Which `projects` row a command against this directory must read or write.
///
/// The marker's id when that row exists, else the oldest row — deterministic
/// either way, which a bare `LIMIT 1` was not.
fn target_project_id(
    conn: &rusqlite::Connection,
    project_dir: &Path,
) -> rusqlite::Result<Option<String>> {
    use rusqlite::OptionalExtension;

    if let Some(id) = marker_project_id(project_dir) {
        let exists: Option<String> = conn
            .query_row("SELECT id FROM projects WHERE id = ?1", [&id], |row| {
                row.get(0)
            })
            .optional()?;
        if exists.is_some() {
            return Ok(exists);
        }
    }
    conn.query_row(
        "SELECT id FROM projects ORDER BY created_at, rowid LIMIT 1",
        [],
        |row| row.get(0),
    )
    .optional()
}

/// [`target_project_id`] for the write paths, where "no project row" is an
/// error rather than something to fall back from.
fn require_target_project_id(conn: &rusqlite::Connection, project_dir: &Path) -> AppResult<String> {
    target_project_id(conn, project_dir)
        .map_err(|e| AppError::Database(e.to_string()))?
        .ok_or_else(|| AppError::Validation("Project has no metadata row".into()))
}

fn project_from_row(row: &rusqlite::Row, project_dir: &str) -> rusqlite::Result<Project> {
    Ok(Project {
        id: row.get(0)?,
        name: row.get(1)?,
        video_path: row.get(2)?,
        project_dir: project_dir.to_string(),
        scheme_path: row.get(3)?,
        sync_offset_ms: row.get(4)?,
        drift_rate: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
        last_video_time: row.get(8)?,
        last_zoom: row.get(9)?,
        author: row.get::<_, Option<String>>(10)?,
        description: row.get::<_, Option<String>>(11)?,
        keywords: row.get::<_, Option<String>>(12)?,
        tracking_epoch: row.get(13)?,
    })
}

/// Read the full Project record from the SQLite singleton, populating
/// `project_dir` from the caller-provided path. Centralised because every
/// project command (create/open/update_*) returns the same shape.
fn load_project_from_conn(conn: &rusqlite::Connection, project_dir: &Path) -> AppResult<Project> {
    let project_dir_str = project_dir.to_string_lossy().to_string();
    let dir = project_dir.to_path_buf();
    use rusqlite::OptionalExtension;

    if let Some(id) =
        target_project_id(conn, &dir).map_err(|e| AppError::Database(e.to_string()))?
    {
        let found = conn
            .query_row(&format!("{PROJECT_COLUMNS} WHERE id = ?1"), [&id], |row| {
                project_from_row(row, &project_dir_str)
            })
            .optional()
            .map_err(|e| AppError::Database(e.to_string()))?;
        if let Some(project) = found {
            return Ok(project);
        }
    }

    conn.query_row(
        &format!("{PROJECT_COLUMNS} ORDER BY created_at, rowid LIMIT 1"),
        [],
        |row| project_from_row(row, &project_dir_str),
    )
    .map_err(|e| AppError::Database(e.to_string()))
}

fn load_project(sqlite: &SqliteDb, project_dir: &Path) -> AppResult<Project> {
    sqlite.with_conn_at(project_dir.join("project.sqlite"), |conn| {
        load_project_from_conn(conn, project_dir)
    })
}

/// Create a new research project
///
/// Creates folder structure, initializes databases, and stores project metadata.
#[tauri::command]
#[specta::specta]
pub async fn create_project(
    app: tauri::AppHandle,
    input: CreateProjectInput,
) -> AppResult<Project> {
    // Creating a project runs schema migrations against two databases and
    // writes to disk; none of it belongs on an async worker.
    let handle = app.clone();
    let project = crate::commands::blocking::run(app, move |app| {
        create_project_blocking(&app.state::<DuckDb>(), &app.state::<SqliteDb>(), input)
    })
    .await?;

    crate::commands::scope::grant_project_paths(
        &handle,
        Path::new(&project.project_dir),
        Some(Path::new(&project.video_path)),
    );

    Ok(project)
}

fn create_project_blocking(
    duckdb: &DuckDb,
    sqlite: &SqliteDb,
    input: CreateProjectInput,
) -> AppResult<Project> {
    if input.name.trim().is_empty() {
        return Err(AppError::Validation("Project name cannot be empty".into()));
    }

    // Validate project_dir: parent must already exist; project_dir itself
    // may not. Rejects `..` and resolves the parent through the filesystem
    // so an attacker can't redirect writes via symlinks above the leaf.
    let project_dir = validate_parent_path(&input.project_dir)?;

    // Validate video_path: must exist on disk and be canonicalisable.
    let video_path = validate_path(&input.video_path)?;

    // Refuse to build a project on top of an existing one. Without this the
    // command happily overwrote the marker and INSERTed a second row into the
    // existing `projects` table, leaving two projects in one database: reads
    // returned whichever row came first and the `update_project_*` commands
    // wrote to both. Nothing surfaced — this call returns a Project assembled
    // from `input`, so the UI looked fine until the next open.
    if project_dir.join(PROJECT_MARKER).exists() {
        return Err(AppError::Validation(format!(
            "{} is already a project. Choose another location or open it instead.",
            project_dir.display()
        )));
    }

    // Create project directory if it doesn't exist (parent is verified above).
    fs::create_dir_all(&project_dir)?;

    // Generate project ID
    let project_id = Uuid::new_v4().to_string();
    let now = chrono_now();

    // Create marker file
    let marker_path = project_dir.join(PROJECT_MARKER);
    fs::write(&marker_path, &project_id)?;

    // scheme_path column kept for backward compatibility but no longer used.
    // Code window layout is now managed entirely via code-window.json on the frontend.
    let scheme_dest: Option<String> = None;

    // Build both databases off to the side. The currently open project stays
    // connected until both candidates have migrated and the metadata row is
    // durable.
    let previous_sqlite = sqlite.connected_path()?;
    let previous_duckdb = duckdb.connected_path()?;
    let sqlite_path = project_dir.join("project.sqlite");
    let prepared_sqlite = SqliteDb::new();
    prepared_sqlite.connect(&sqlite_path)?;
    prepared_sqlite.init_schema()?;

    // Insert project metadata. Store the canonicalised video_path so future
    // opens compare cleanly across windows/sessions.
    let video_path_str = video_path.to_string_lossy().to_string();
    prepared_sqlite.with_conn_at(&sqlite_path, |conn| {
        conn.execute(
            "INSERT INTO projects (id, name, video_path, scheme_path, sync_offset_ms, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 0, ?5, ?5)",
            rusqlite::params![project_id, input.name, video_path_str, scheme_dest, now],
        )?;
        Ok(())
    })?;

    // Initialize DuckDB database (empty tables for tracking data)
    let duckdb_path = project_dir.join("project-tracking.duckdb");
    let prepared_duckdb = DuckDb::new();
    prepared_duckdb.connect(&duckdb_path)?;
    prepared_duckdb.init_schema()?;

    commit_project_session(
        sqlite,
        duckdb,
        previous_sqlite,
        previous_duckdb,
        Some(prepared_sqlite),
        Some(prepared_duckdb),
    )?;

    log::info!("Created project '{}' at {:?}", input.name, project_dir);

    Ok(Project {
        id: project_id,
        name: input.name,
        video_path: video_path_str,
        project_dir: project_dir.to_string_lossy().to_string(),
        scheme_path: scheme_dest,
        sync_offset_ms: 0.0,
        drift_rate: 1.0,
        created_at: now.clone(),
        updated_at: now,
        last_video_time: 0.0,
        last_zoom: 20.0,
        author: None,
        description: None,
        keywords: None,
        tracking_epoch: 0.0,
    })
}

/// Open an existing project from a directory
#[tauri::command]
#[specta::specta]
pub async fn open_project(app: tauri::AppHandle, project_dir: String) -> AppResult<Project> {
    // Everything up to the preferences write is blocking: two connections,
    // two schema migrations and a metadata read. The preference update is
    // async and stays on the runtime, after the handoff returns.
    let handle = app.clone();
    let project = crate::commands::blocking::run(app, move |app| {
        open_project_blocking(
            &app.state::<DuckDb>(),
            &app.state::<SqliteDb>(),
            app,
            project_dir,
        )
    })
    .await?;

    // Authorise the webview to read this project's media before anything
    // tries to. Replaces the `**` asset-protocol wildcard the app used to
    // ship; see `commands::scope`.
    crate::commands::scope::grant_project_paths(
        &handle,
        Path::new(&project.project_dir),
        Some(Path::new(&project.video_path)),
    );

    // Persisting the convenience "last project" pointer must not make an
    // otherwise valid project fail to open, but failures remain observable.
    use crate::commands::preferences::{load_preferences, save_preferences};
    match load_preferences(handle.clone()).await {
        Ok(mut prefs) => {
            prefs.last_project_path = Some(project.project_dir.clone());
            if let Err(error) = save_preferences(handle, prefs).await {
                log::warn!("Failed to save last_project_path: {error}");
            }
        }
        Err(error) => log::warn!("Failed to load preferences: {error}"),
    }

    log::info!(
        "Opened project '{}' from {}",
        project.name,
        project.project_dir
    );

    Ok(project)
}

fn open_project_blocking(
    duckdb: &DuckDb,
    sqlite: &SqliteDb,
    app: &AppHandle,
    project_dir: String,
) -> AppResult<Project> {
    let project_dir = validate_path(&project_dir)?;

    log::info!("Attempting to open project at: {:?}", project_dir);

    // Defensive cleanup: stop any leftover live capture from a previous
    // session BEFORE we switch the DBs over. Frontend `stopLiveCapture`
    // is supposed to fire on project close, but it used to gate on the
    // frontend `status` field — which goes stale on HMR / window reload
    // and leaves FFmpeg writing to the previous project's MP4 forever.
    // The symptom: reopening a live project shows "video error 4" in
    // the VideoPanel because the MP4 is still mid-write (fragmented
    // with empty moov) while the orphan FFmpeg keeps appending segments
    // to a stale HLS temp dir. `force_stop` asks FFmpeg to exit (SIGTERM;
    // 'q' on stdin on Windows), SIGKILLs only after a 12 s grace, and remuxes
    // the MP4 when the session needs it (a device recording, or a forced
    // kill) — so on re-open the file is a moov-at-front MP4 WebKit can play.
    //
    // Both pipelines, not just the capture: the same stale frontend state
    // leaves a network preview running, and that one holds its FFmpeg child,
    // its HLS server thread and its port into the project we are opening.
    crate::commands::live::stop_all_live_pipelines(app);

    // Check for marker file
    let marker_path = project_dir.join(PROJECT_MARKER);
    if !marker_path.exists() {
        log::error!("Marker file missing at {:?}", marker_path);
        return Err(AppError::Validation(
            "Not a valid research project folder".into(),
        ));
    }

    // Capture the old generation before preparing the candidates. The commit
    // verifies it again, so concurrent open requests cannot overwrite each
    // other with a stale pair.
    let previous_sqlite = sqlite.connected_path()?;
    let previous_duckdb = duckdb.connected_path()?;

    // Open SQLite database (singleton — `connect` is a no-op if a child
    // window already opened the same project).
    let sqlite_path = project_dir.join("project.sqlite");
    if !sqlite_path.exists() {
        log::error!("SQLite DB missing at {:?}", sqlite_path);
        return Err(AppError::FileNotFound("Project database not found".into()));
    }

    log::info!("Preparing SQLite connection...");
    let prepared_sqlite = if previous_sqlite.as_deref() == Some(sqlite_path.as_path()) {
        sqlite.init_schema()?;
        None
    } else {
        let candidate = SqliteDb::new();
        candidate.connect(&sqlite_path)?;
        candidate.init_schema()?;
        Some(candidate)
    };

    let duckdb_path = project_dir.join("project-tracking.duckdb");
    log::info!("Preparing DuckDB connection at {:?}...", duckdb_path);
    let prepared_duckdb = if previous_duckdb.as_deref() == Some(duckdb_path.as_path()) {
        duckdb.init_schema()?;
        None
    } else {
        let candidate = DuckDb::new();
        candidate.connect(&duckdb_path)?;
        candidate.init_schema()?;
        Some(candidate)
    };

    log::info!("Loading project metadata from candidate SQLite...");
    let project = match prepared_sqlite.as_ref() {
        Some(candidate) => load_project(candidate, &project_dir)?,
        None => load_project(sqlite, &project_dir)?,
    };

    commit_project_session(
        sqlite,
        duckdb,
        previous_sqlite,
        previous_duckdb,
        prepared_sqlite,
        prepared_duckdb,
    )?;
    log::info!("Metadata loaded for project: {}", project.name);

    Ok(project)
}

/// Check if a video file exists at the given path
#[tauri::command]
#[specta::specta]
pub fn check_video_exists(video_path: String) -> bool {
    PathBuf::from(&video_path).exists()
}

/// Update the video path for an existing project
///
/// Used when a video file has been moved and needs to be re-linked.
#[tauri::command]
#[specta::specta]
pub async fn update_project_video_path(
    app: AppHandle,
    project_dir: String,
    new_video_path: String,
) -> AppResult<Project> {
    let new_video_canonical = validate_path(&new_video_path)?;
    // The relinked file is usually outside the project directory, so it needs
    // its own grant before the webview asks the asset protocol for it. Done
    // here rather than inside the handoff: a scope grant is cheap and belongs
    // with the command, not with the database work.
    crate::commands::scope::grant_media_file(&app, &new_video_canonical);

    blocking::with(app, move |sqlite: &SqliteDb| {
        let project_dir = validate_path(&project_dir)?;
        let new_video_path = new_video_canonical.to_string_lossy().to_string();

        // Check for marker file
        let marker_path = project_dir.join(PROJECT_MARKER);
        if !marker_path.exists() {
            return Err(AppError::Validation(
                "Not a valid research project folder".into(),
            ));
        }

        // Sanity-check the SQLite path (the singleton should already be
        // connected, but error out clearly if open_project was never called).
        let sqlite_path = project_dir.join("project.sqlite");
        let now = chrono_now();

        // Update video path. Scoped to the directory's own row: an
        // unqualified UPDATE rewrote every row, which in a database holding two
        // projects relinked both of them at once.
        let dir = project_dir.clone();
        let video_path_param = new_video_path.clone();
        sqlite.with_conn_at(&sqlite_path, move |conn| {
            let id = require_target_project_id(conn, &dir)?;
            conn.execute(
                "UPDATE projects SET video_path = ?1, updated_at = ?2 WHERE id = ?3",
                rusqlite::params![video_path_param, now, id],
            )?;
            Ok(())
        })?;

        let project = load_project(sqlite, &project_dir)?;

        log::info!(
            "Updated video path for project '{}' to: {}",
            project.name,
            new_video_path
        );

        Ok(project)
    })
    .await
}

/// Update the sync parameters (offset and drift rate) for a project
#[tauri::command]
#[specta::specta]
pub async fn update_project_sync_offset(
    app: AppHandle,
    project_dir: String,
    offset_ms: f64,
    drift_rate: Option<f64>,
) -> AppResult<Project> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        let project_dir = validate_path(&project_dir)?;

        // Check for marker file
        let marker_path = project_dir.join(PROJECT_MARKER);
        if !marker_path.exists() {
            return Err(AppError::Validation(
                "Not a valid research project folder".into(),
            ));
        }

        let sqlite_path = project_dir.join("project.sqlite");
        let now = chrono_now();
        let drift = drift_rate.unwrap_or(1.0);

        // Update sync offset and drift rate (this directory's row only).
        let dir = project_dir.clone();
        sqlite.with_conn_at(&sqlite_path, move |conn| {
            let id = require_target_project_id(conn, &dir)?;
            conn.execute(
                "UPDATE projects SET sync_offset_ms = ?1, drift_rate = ?2, updated_at = ?3
                 WHERE id = ?4",
                rusqlite::params![offset_ms, drift, now, id],
            )?;
            Ok(())
        })?;

        let project = load_project(sqlite, &project_dir)?;

        log::info!(
            "Updated sync params for project '{}': offset={}ms, drift={}",
            project.name,
            offset_ms,
            drift
        );

        Ok(project)
    })
    .await
}

/// Update the project state (last video time, zoom)
///
/// Called periodically or on pause to save session state.
#[tauri::command]
#[specta::specta]
pub async fn update_project_state(
    app: AppHandle,
    project_dir: String,
    video_time: f64,
    zoom: f64,
) -> AppResult<()> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        let project_dir = validate_path(&project_dir)?;

        let sqlite_path = project_dir.join("project.sqlite");

        let now = chrono_now();
        let dir = project_dir.clone();
        sqlite.with_conn_at(&sqlite_path, move |conn| {
            let id = require_target_project_id(conn, &dir)?;
            conn.execute(
                "UPDATE projects SET last_video_time = ?1, last_zoom = ?2, updated_at = ?3
                 WHERE id = ?4",
                rusqlite::params![video_time, zoom, now, id],
            )?;
            Ok(())
        })?;

        Ok(())
    })
    .await
}

/// Update project metadata (Author, Description, Keywords)
#[tauri::command]
#[specta::specta]
pub async fn update_project_metadata(
    app: AppHandle,
    project_dir: String,
    author: Option<String>,
    description: Option<String>,
    keywords: Option<String>,
) -> AppResult<Project> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        let project_dir = validate_path(&project_dir)?;
        let sqlite_path = project_dir.join("project.sqlite");

        let now = chrono_now();
        let dir = project_dir.clone();
        sqlite.with_conn_at(&sqlite_path, move |conn| {
            let id = require_target_project_id(conn, &dir)?;
            conn.execute(
                "UPDATE projects SET author = ?1, description = ?2, keywords = ?3, updated_at = ?4
                 WHERE id = ?5",
                rusqlite::params![author, description, keywords, now, id],
            )?;
            Ok(())
        })?;

        let project = load_project(sqlite, &project_dir)?;

        log::info!("Updated metadata for project '{}'", project.name);
        Ok(project)
    })
    .await
}

/// Get current ISO 8601 timestamp
fn chrono_now() -> String {
    chrono::Utc::now().to_rfc3339()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    /// Helper: open a fresh, schema-initialized SqliteDb at `path`.
    /// Mirrors the DuckDb test fixture pattern.
    fn setup_sqlite(path: &std::path::Path) -> SqliteDb {
        let db = SqliteDb::new();
        db.connect(path).unwrap();
        db.init_schema().unwrap();
        db
    }

    #[test]
    fn test_load_project_round_trips_metadata() {
        // Smoke-test the central `load_project` helper used by every
        // project-update command. Insert a row, then read it back via
        // the singleton helper and verify the fields propagate.
        let dir = tempdir().unwrap();
        let sqlite_path = dir.path().join("project.sqlite");
        let db = setup_sqlite(&sqlite_path);

        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO projects (id, name, video_path, author, description, keywords, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                rusqlite::params![
                    "p1",
                    "Test Project",
                    "/tmp/video.mp4",
                    "Dr. Tester",
                    "A test project",
                    "tag1, tag2",
                    "2023-01-01"
                ],
            )?;
            Ok(())
        })
        .unwrap();

        let project = load_project(&db, dir.path()).unwrap();

        assert_eq!(project.id, "p1");
        assert_eq!(project.name, "Test Project");
        assert_eq!(project.author.as_deref(), Some("Dr. Tester"));
        assert_eq!(project.description.as_deref(), Some("A test project"));
        assert_eq!(project.keywords.as_deref(), Some("tag1, tag2"));
        // Defaults provided by migrations:
        assert!((project.drift_rate - 1.0).abs() < 0.001);
        assert!((project.last_zoom - 20.0).abs() < 0.001);
    }

    /// Insert a `projects` row and return its id.
    fn insert_project(db: &SqliteDb, id: &str, name: &str, created_at: &str) {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO projects (id, name, video_path, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?4)",
                rusqlite::params![id, name, "/tmp/video.mp4", created_at],
            )?;
            Ok(())
        })
        .unwrap();
    }

    fn project_count(db: &SqliteDb) -> i64 {
        db.with_conn(|conn| {
            Ok(conn
                .query_row("SELECT COUNT(*) FROM projects", [], |row| row.get(0))
                .unwrap())
        })
        .unwrap()
    }

    #[test]
    fn creating_a_project_on_top_of_one_is_refused() {
        // The regression that made this guard necessary: the command used to
        // overwrite the marker and INSERT a second row, leaving two projects
        // in one database with no way to reach one of them.
        let parent = tempdir().unwrap();
        let project_dir = parent.path().join("Final");
        std::fs::create_dir_all(&project_dir).unwrap();
        std::fs::write(project_dir.join(PROJECT_MARKER), Uuid::new_v4().to_string()).unwrap();

        let sqlite_path = project_dir.join("project.sqlite");
        let sqlite = setup_sqlite(&sqlite_path);
        insert_project(&sqlite, "existing", "Final", "2023-01-01");

        let video = parent.path().join("match.mp4");
        std::fs::write(&video, b"not really a video").unwrap();

        let duckdb = DuckDb::new();
        let error = create_project_blocking(
            &duckdb,
            &sqlite,
            CreateProjectInput {
                name: "Final".into(),
                project_dir: project_dir.to_string_lossy().to_string(),
                video_path: video.to_string_lossy().to_string(),
                scheme_path: None,
            },
        )
        .unwrap_err();

        assert!(
            matches!(error, AppError::Validation(_)),
            "expected a validation error, got {error:?}"
        );
        // The pre-existing database is untouched: still exactly one project.
        assert_eq!(project_count(&sqlite), 1);
    }

    #[test]
    fn load_project_picks_the_row_the_marker_names() {
        // A database that already holds two rows (written before the guard
        // above existed) must still resolve to ONE project, and it must be the
        // one whose id the directory's marker carries — not whichever row
        // SQLite happens to return first.
        let dir = tempdir().unwrap();
        let sqlite_path = dir.path().join("project.sqlite");
        let db = setup_sqlite(&sqlite_path);

        insert_project(&db, "older", "Older", "2023-01-01");
        let wanted = Uuid::new_v4().to_string();
        insert_project(&db, &wanted, "Newer", "2024-01-01");
        std::fs::write(dir.path().join(PROJECT_MARKER), &wanted).unwrap();

        let project = load_project(&db, dir.path()).unwrap();
        assert_eq!(project.id, wanted);
        assert_eq!(project.name, "Newer");
    }

    #[test]
    fn load_project_falls_back_to_the_oldest_row_without_a_usable_marker() {
        // Directories from before the marker carried a UUID: the fallback has
        // to be deterministic, which a bare `LIMIT 1` was not.
        let dir = tempdir().unwrap();
        let sqlite_path = dir.path().join("project.sqlite");
        let db = setup_sqlite(&sqlite_path);

        insert_project(&db, "older", "Older", "2023-01-01");
        insert_project(&db, "newer", "Newer", "2024-01-01");
        std::fs::write(dir.path().join(PROJECT_MARKER), "").unwrap();

        assert_eq!(load_project(&db, dir.path()).unwrap().id, "older");

        // A marker naming a row that is not in this database behaves the same.
        std::fs::write(dir.path().join(PROJECT_MARKER), Uuid::new_v4().to_string()).unwrap();
        assert_eq!(load_project(&db, dir.path()).unwrap().id, "older");
    }

    #[test]
    fn updates_touch_only_the_marked_row() {
        // The unqualified `UPDATE projects SET ...` rewrote every row, so
        // relinking a video in one project relinked the other one too.
        let dir = tempdir().unwrap();
        let sqlite_path = dir.path().join("project.sqlite");
        let db = setup_sqlite(&sqlite_path);

        insert_project(&db, "other", "Other", "2023-01-01");
        let wanted = Uuid::new_v4().to_string();
        insert_project(&db, &wanted, "Mine", "2024-01-01");
        std::fs::write(dir.path().join(PROJECT_MARKER), &wanted).unwrap();

        let project_dir = dir.path().to_path_buf();
        db.with_conn_at(&sqlite_path, move |conn| {
            let id = require_target_project_id(conn, &project_dir)?;
            conn.execute(
                "UPDATE projects SET video_path = ?1, updated_at = ?2 WHERE id = ?3",
                rusqlite::params!["/tmp/relinked.mp4", "2024-06-01", id],
            )?;
            Ok(())
        })
        .unwrap();

        let untouched: String = db
            .with_conn(|conn| {
                Ok(conn
                    .query_row(
                        "SELECT video_path FROM projects WHERE id = ?1",
                        ["other"],
                        |row| row.get(0),
                    )
                    .unwrap())
            })
            .unwrap();
        assert_eq!(
            untouched, "/tmp/video.mp4",
            "the other project's video path must not move"
        );
        assert_eq!(
            load_project(&db, dir.path()).unwrap().video_path,
            "/tmp/relinked.mp4"
        );
    }
}
