//! Project commands
//!
//! Tauri commands for project creation and management.

use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

use crate::commands::blocking;
use crate::db::{DuckDb, SqliteDb};
use crate::error::{AppError, AppResult};
use crate::models::{CreateProjectInput, Project};
use crate::utils::path::{validate_parent_path, validate_path};

/// Marker file name to identify research project folders
const PROJECT_MARKER: &str = ".research-project";

use tauri::{AppHandle, Manager};

/// Read the full Project record from the SQLite singleton, populating
/// `project_dir` from the caller-provided path. Centralised because every
/// project command (create/open/update_*) returns the same shape.
fn load_project(sqlite: &SqliteDb, project_dir: &Path) -> AppResult<Project> {
    let project_dir_str = project_dir.to_string_lossy().to_string();
    sqlite.with_conn_at(project_dir.join("project.sqlite"), |conn| {
        conn.query_row(
            "SELECT id, name, video_path, scheme_path, sync_offset_ms,
                    COALESCE(drift_rate, 1.0), created_at, updated_at,
                    COALESCE(last_video_time, 0.0), COALESCE(last_zoom, 20.0),
                    author, description, keywords, COALESCE(tracking_epoch, 0.0)
             FROM projects LIMIT 1",
            [],
            |row| {
                Ok(Project {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    video_path: row.get(2)?,
                    project_dir: project_dir_str.clone(),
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
            },
        )
        .map_err(|e| AppError::Database(e.to_string()))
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

    // Connect the singleton to this project's SQLite file and run migrations.
    let sqlite_path = project_dir.join("project.sqlite");
    sqlite.connect(&sqlite_path)?;
    sqlite.init_schema()?;

    // Insert project metadata. Store the canonicalised video_path so future
    // opens compare cleanly across windows/sessions.
    let video_path_str = video_path.to_string_lossy().to_string();
    sqlite.with_conn_at(&sqlite_path, |conn| {
        conn.execute(
            "INSERT INTO projects (id, name, video_path, scheme_path, sync_offset_ms, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 0, ?5, ?5)",
            rusqlite::params![project_id, input.name, video_path_str, scheme_dest, now],
        )?;
        Ok(())
    })?;

    // Initialize DuckDB database (empty tables for tracking data)
    let duckdb_path = project_dir.join("project-tracking.duckdb");
    // Use the managed state to connect and init
    duckdb.connect(&duckdb_path)?;
    duckdb.init_schema()?;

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

    // Open SQLite database (singleton — `connect` is a no-op if a child
    // window already opened the same project).
    let sqlite_path = project_dir.join("project.sqlite");
    if !sqlite_path.exists() {
        log::error!("SQLite DB missing at {:?}", sqlite_path);
        return Err(AppError::FileNotFound("Project database not found".into()));
    }

    log::info!("Opening SQLite connection...");
    sqlite.connect(&sqlite_path)?;
    log::info!("SQLite connection opened. Initializing schema...");
    sqlite.init_schema()?;
    log::info!("SQLite schema initialized.");

    // Connect managed DuckDB
    let duckdb_path = project_dir.join("project-tracking.duckdb");
    log::info!("Connecting to DuckDB at {:?}...", duckdb_path);
    duckdb.connect(&duckdb_path)?;
    duckdb.init_schema()?;
    log::info!("DuckDB connected and initialized.");

    // Load project metadata
    log::info!("Loading project metadata from SQLite...");
    let project = load_project(sqlite, &project_dir)?;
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

        // Update video path
        sqlite.with_conn_at(&sqlite_path, |conn| {
            conn.execute(
                "UPDATE projects SET video_path = ?1, updated_at = ?2",
                rusqlite::params![new_video_path, now],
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

        // Update sync offset and drift rate
        sqlite.with_conn_at(&sqlite_path, |conn| {
            conn.execute(
                "UPDATE projects SET sync_offset_ms = ?1, drift_rate = ?2, updated_at = ?3",
                rusqlite::params![offset_ms, drift, now],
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
        sqlite.with_conn_at(&sqlite_path, |conn| {
            conn.execute(
                "UPDATE projects SET last_video_time = ?1, last_zoom = ?2, updated_at = ?3",
                rusqlite::params![video_time, zoom, now],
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
        sqlite.with_conn_at(&sqlite_path, |conn| {
            conn.execute(
                "UPDATE projects SET author = ?1, description = ?2, keywords = ?3, updated_at = ?4",
                rusqlite::params![author, description, keywords, now],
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
}
