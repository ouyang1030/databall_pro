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
use crate::utils::path::{
    from_project_relative, to_project_relative, validate_parent_path, validate_path,
};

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
/// directory mean". Older databases can hold more than one row (a project
/// created on top of another); `create_project_blocking` now refuses that.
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
pub(crate) fn require_target_project_id(
    conn: &rusqlite::Connection,
    project_dir: &Path,
) -> AppResult<String> {
    target_project_id(conn, project_dir)
        .map_err(|e| AppError::Database(e.to_string()))?
        .ok_or_else(|| AppError::Validation("Project has no metadata row".into()))
}

/// Point this directory's project at `video_path`.
///
/// A video inside the project folder is stored relative to it, so it is still
/// found after the folder moves. Readers get the absolute path back.
fn store_video_path(
    conn: &rusqlite::Connection,
    project_dir: &Path,
    video_path: &str,
) -> AppResult<()> {
    // Scoped to the directory's own row: an unqualified UPDATE rewrote every
    // row, which in a database holding two projects relinked both at once.
    let id = require_target_project_id(conn, project_dir)?;
    conn.execute(
        "UPDATE projects SET video_path = ?1, updated_at = ?2 WHERE id = ?3",
        rusqlite::params![
            to_project_relative(project_dir, video_path),
            chrono_now(),
            id
        ],
    )?;
    Ok(())
}

/// Move a video path an earlier build stored absolute to the form
/// [`store_video_path`] writes, when the video is in the project folder.
/// `open_project` runs it on every open; once moved there is nothing to do.
///
/// A path into a folder the project has since left stays as it is, for the
/// user to relink. The video is never looked up by its file name: another file
/// of the same name would put every annotation on the wrong footage.
///
/// Returns whether the row changed.
fn relativize_video_path(conn: &rusqlite::Connection, project_dir: &Path) -> AppResult<bool> {
    let id = require_target_project_id(conn, project_dir)?;
    let stored: String = conn.query_row(
        "SELECT video_path FROM projects WHERE id = ?1",
        [&id],
        |row| row.get(0),
    )?;
    let relative = to_project_relative(project_dir, &stored);
    if relative == stored {
        return Ok(false);
    }
    conn.execute(
        "UPDATE projects SET video_path = ?1 WHERE id = ?2",
        rusqlite::params![relative, id],
    )?;
    Ok(true)
}

fn project_from_row(row: &rusqlite::Row, project_dir: &Path) -> rusqlite::Result<Project> {
    let stored_video_path: String = row.get(2)?;
    Ok(Project {
        id: row.get(0)?,
        name: row.get(1)?,
        video_path: from_project_relative(project_dir, &stored_video_path)
            .to_string_lossy()
            .into_owned(),
        project_dir: project_dir.to_string_lossy().into_owned(),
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
    let id = require_target_project_id(conn, project_dir)?;
    conn.query_row(&format!("{PROJECT_COLUMNS} WHERE id = ?1"), [&id], |row| {
        project_from_row(row, project_dir)
    })
    .map_err(|e| AppError::Database(e.to_string()))
}

pub(super) fn load_project(sqlite: &SqliteDb, project_dir: &Path) -> AppResult<Project> {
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

    // A failure part-way used to leave the marker and whichever database had
    // been built: the folder was then refused as "already a project" and could
    // not be opened as one either. The commit is the last step and publishes
    // nothing when it fails, so on any error nothing has used these files yet.
    let new_files = NewProjectFiles::before(&project_dir);
    let result = build_project(duckdb, sqlite, &project_dir, &video_path, input);
    if result.is_err() {
        new_files.remove();
    }
    result
}

/// What `create_project_blocking` may add to the chosen folder, minus what
/// was already there, so a failed create removes only its own files.
struct NewProjectFiles {
    dir: PathBuf,
    dir_existed: bool,
    files: Vec<PathBuf>,
}

impl NewProjectFiles {
    fn before(project_dir: &Path) -> Self {
        let files = [
            PROJECT_MARKER,
            "project.sqlite",
            "project.sqlite-wal",
            "project.sqlite-shm",
            "project.sqlite-journal",
            "project-tracking.duckdb",
            "project-tracking.duckdb.wal",
        ]
        .iter()
        .map(|name| project_dir.join(name))
        .filter(|path| !path.exists())
        .collect();
        Self {
            dir: project_dir.to_path_buf(),
            dir_existed: project_dir.exists(),
            files,
        }
    }

    fn remove(self) {
        for file in self.files.iter().filter(|file| file.exists()) {
            if let Err(error) = fs::remove_file(file) {
                log::warn!(
                    "Could not remove {} after a failed create: {error}",
                    file.display()
                );
            }
        }
        if !self.dir_existed {
            if let Err(error) = fs::remove_dir(&self.dir) {
                log::warn!(
                    "Could not remove {} after a failed create: {error}",
                    self.dir.display()
                );
            }
        }
    }
}

/// The part of `create_project_blocking` that writes into `project_dir`. The
/// prepared connections are dropped by the time it returns, so a failure's
/// files can be removed.
fn build_project(
    duckdb: &DuckDb,
    sqlite: &SqliteDb,
    project_dir: &Path,
    video_path: &Path,
    input: CreateProjectInput,
) -> AppResult<Project> {
    // Create project directory if it doesn't exist (parent is verified above).
    fs::create_dir_all(project_dir)?;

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

    // Insert project metadata. The canonicalised video_path is what the window
    // gets, so future opens compare cleanly across windows/sessions; a video
    // inside the folder is stored relative to it (see `store_video_path`).
    let video_path_str = video_path.to_string_lossy().to_string();
    let stored_video_path = to_project_relative(project_dir, &video_path_str);
    prepared_sqlite.with_conn_at(&sqlite_path, |conn| {
        conn.execute(
            "INSERT INTO projects (id, name, video_path, scheme_path, sync_offset_ms, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 0, ?5, ?5)",
            rusqlite::params![project_id, input.name, stored_video_path, scheme_dest, now],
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
pub async fn open_project(
    app: tauri::AppHandle,
    window: tauri::Window,
    project_dir: String,
) -> AppResult<Project> {
    let ends_live_capture = open_ends_live_capture(window.label());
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
            ends_live_capture,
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

    if !ends_live_capture {
        return Ok(project);
    }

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

/// Whether an `open_project` from this window ends a running live capture.
///
/// Only the main window switches projects. The Code Window and Telestration
/// call the same command to attach to the project the main window already has
/// open — and a Code Window opened to tag a live session must not stop the
/// recording it was opened for.
fn open_ends_live_capture(window_label: &str) -> bool {
    window_label == "main"
}

fn open_project_blocking(
    duckdb: &DuckDb,
    sqlite: &SqliteDb,
    app: &AppHandle,
    project_dir: String,
    ends_live_capture: bool,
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
    if ends_live_capture {
        crate::commands::live::stop_all_live_pipelines(app);
    }

    let marker_path = project_dir.join(PROJECT_MARKER);
    if !marker_path.exists() {
        log::error!("Marker file missing at {:?}", marker_path);
        return Err(AppError::Validation(
            "Not a valid research project folder".into(),
        ));
    }

    // An auxiliary window may still have the previous project's URL.
    // Only attach through the path-checked read, never prepare a switch.
    if !ends_live_capture {
        return load_project(sqlite, &project_dir);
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

    let project_sqlite = prepared_sqlite.as_ref().unwrap_or(sqlite);

    // A video path an earlier build stored absolute. Either form can be read,
    // so a failure here must not keep the project from opening.
    match project_sqlite.with_conn_at(&sqlite_path, |conn| {
        relativize_video_path(conn, &project_dir)
    }) {
        Ok(false) => {}
        Ok(true) => log::info!("Stored the video path relative to the project folder"),
        Err(error) => log::warn!("Could not store the video path relative: {error}"),
    }

    log::info!("Loading project metadata from candidate SQLite...");
    let project = load_project(project_sqlite, &project_dir)?;

    // Effects and holds an earlier build stored under an in-project clip's
    // absolute path. Left alone they only stay hidden, so a failure here must
    // not keep the project from opening.
    match project_sqlite.with_conn_at(&sqlite_path, |conn| {
        crate::commands::vfx::relativize_clip_keys(conn, &project_dir)
    }) {
        Ok(0) => {}
        Ok(moved) => log::info!("Moved {moved} effect/hold rows to project-relative clip keys"),
        Err(error) => log::warn!("Could not move effects stored by absolute clip path: {error}"),
    }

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

        let marker_path = project_dir.join(PROJECT_MARKER);
        if !marker_path.exists() {
            return Err(AppError::Validation(
                "Not a valid research project folder".into(),
            ));
        }

        // Sanity-check the SQLite path (the singleton should already be
        // connected, but error out clearly if open_project was never called).
        let sqlite_path = project_dir.join("project.sqlite");
        sqlite.with_conn_at(&sqlite_path, |conn| {
            store_video_path(conn, &project_dir, &new_video_path)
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

        let marker_path = project_dir.join(PROJECT_MARKER);
        if !marker_path.exists() {
            return Err(AppError::Validation(
                "Not a valid research project folder".into(),
            ));
        }

        let sqlite_path = project_dir.join("project.sqlite");
        let now = chrono_now();
        let drift = validated_drift(drift_rate)?;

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

fn validated_drift(rate: Option<f64>) -> AppResult<f64> {
    let rate = rate.unwrap_or(1.0);
    if !rate.is_finite() || rate <= 0.0 {
        return Err(AppError::Validation(
            "The project's drift rate must be positive".into(),
        ));
    }
    Ok(rate)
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
    fn rejects_invalid_drift_before_saving() {
        for rate in [0.0, -0.001, f64::INFINITY, f64::NAN] {
            assert!(validated_drift(Some(rate)).is_err());
        }
        assert_eq!(validated_drift(Some(0.001)).unwrap(), 0.001);
        assert_eq!(validated_drift(None).unwrap(), 1.0);
    }

    #[test]
    fn only_the_main_window_ends_a_live_capture_by_opening_a_project() {
        assert!(open_ends_live_capture("main"));
        // Both attach to the main window's project through `open_project`.
        assert!(!open_ends_live_capture("code-window"));
        assert!(!open_ends_live_capture("telestration"));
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

    /// An open project whose DuckDB is being written to: switching away from
    /// it is refused, after the new project's databases are already built.
    struct BusyProject {
        _parent: tempfile::TempDir,
        parent: PathBuf,
        sqlite: SqliteDb,
        duckdb: DuckDb,
        lease: Option<crate::db::DuckDbWriteLease>,
    }

    fn busy_project() -> BusyProject {
        let dir = tempdir().unwrap();
        let parent = dir.path().to_path_buf();
        let open_dir = parent.join("Open");
        std::fs::create_dir_all(&open_dir).unwrap();
        let sqlite = setup_sqlite(&open_dir.join("project.sqlite"));
        let duck_path = open_dir.join("project-tracking.duckdb");
        let duckdb = DuckDb::new();
        duckdb.connect(&duck_path).unwrap();
        duckdb.init_schema().unwrap();
        let lease = Some(duckdb.begin_write_session_at(&duck_path).unwrap());
        std::fs::write(parent.join("match.mp4"), b"not really a video").unwrap();
        BusyProject {
            _parent: dir,
            parent,
            sqlite,
            duckdb,
            lease,
        }
    }

    fn create_in(busy: &BusyProject, project_dir: &Path) -> AppResult<Project> {
        create_project_blocking(
            &busy.duckdb,
            &busy.sqlite,
            CreateProjectInput {
                name: "Final".into(),
                project_dir: project_dir.to_string_lossy().to_string(),
                video_path: busy.parent.join("match.mp4").to_string_lossy().to_string(),
                scheme_path: None,
            },
        )
    }

    fn entries(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn a_failed_create_leaves_the_folder_free_for_another_try() {
        // The marker used to stay behind with both databases: the retry was
        // refused as "already a project", and the folder could not be opened
        // as one either.
        let mut busy = busy_project();
        let project_dir = busy.parent.join("Final");

        let error = create_in(&busy, &project_dir).unwrap_err();
        assert!(matches!(error, AppError::Validation(_)), "{error:?}");
        assert!(
            !project_dir.exists(),
            "left behind: {:?}",
            entries(&project_dir)
        );

        busy.lease = None;
        let project = create_in(&busy, &project_dir).unwrap();
        assert_eq!(
            busy.sqlite.connected_path().unwrap(),
            Some(Path::new(&project.project_dir).join("project.sqlite"))
        );
        assert_eq!(project_count(&busy.sqlite), 1);
    }

    #[test]
    fn a_failed_create_keeps_what_the_chosen_folder_already_held() {
        let busy = busy_project();
        let project_dir = busy.parent.join("Season");
        std::fs::create_dir_all(&project_dir).unwrap();
        std::fs::write(project_dir.join("notes.txt"), b"mine").unwrap();

        create_in(&busy, &project_dir).unwrap_err();

        assert_eq!(entries(&project_dir), ["notes.txt"]);
    }

    #[test]
    fn auxiliary_windows_can_only_read_the_attached_project() {
        let busy = busy_project();
        insert_project(&busy.sqlite, "open", "Open", "2026-01-01");
        assert!(load_project(&busy.sqlite, &busy.parent.join("Old")).is_err());
        let current = load_project(&busy.sqlite, &busy.parent.join("Open")).unwrap();
        assert_eq!(current.id, "open");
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

        db.with_conn_at(&sqlite_path, |conn| {
            store_video_path(conn, dir.path(), "/tmp/relinked.mp4")
        })
        .unwrap();

        assert_eq!(
            stored_video_path(&db, "other"),
            "/tmp/video.mp4",
            "the other project's video path must not move"
        );
        assert_eq!(
            load_project(&db, dir.path()).unwrap().video_path,
            "/tmp/relinked.mp4"
        );
    }

    /// What the `projects` row holds, before it is resolved for the window.
    fn stored_video_path(db: &SqliteDb, id: &str) -> String {
        db.with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT video_path FROM projects WHERE id = ?1",
                [id],
                |row| row.get(0),
            )?)
        })
        .unwrap()
    }

    fn text(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    /// A resolved project folder with a video in it and one row, id `p`, whose
    /// video path is exactly `stored` — as some build left it.
    fn project_storing(parent: &Path, stored: impl Fn(&Path) -> String) -> (PathBuf, SqliteDb) {
        let root = parent.canonicalize().unwrap().join("match");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("live.mp4"), b"not really a video").unwrap();
        let db = setup_sqlite(&root.join("project.sqlite"));
        insert_project(&db, "p", "Match", "2023-01-01");
        let stored = stored(&root);
        db.with_conn(|conn| {
            conn.execute("UPDATE projects SET video_path = ?1", [stored])?;
            Ok(())
        })
        .unwrap();
        (root, db)
    }

    /// Close the project, move its folder, and open its database there.
    fn move_project(root: &Path, db: &SqliteDb) -> (PathBuf, SqliteDb) {
        db.close();
        let moved = root.with_file_name("match-on-another-computer");
        std::fs::rename(root, &moved).unwrap();
        let db = setup_sqlite(&moved.join("project.sqlite"));
        (moved, db)
    }

    #[test]
    fn a_project_created_around_its_video_finds_it_after_a_move() {
        // A live capture records into the folder before the project exists.
        let parent = tempdir().unwrap();
        let root = parent.path().canonicalize().unwrap().join("match");
        std::fs::create_dir_all(&root).unwrap();
        let video = root.join("live.mp4");
        std::fs::write(&video, b"not really a video").unwrap();

        let (sqlite, duckdb) = (SqliteDb::new(), DuckDb::new());
        let created = create_project_blocking(
            &duckdb,
            &sqlite,
            CreateProjectInput {
                name: "Match".into(),
                project_dir: text(&root),
                video_path: text(&video),
                scheme_path: None,
            },
        )
        .unwrap();
        // The window is given the absolute path, now and on the next open.
        assert_eq!(created.video_path, text(&video));
        assert_eq!(
            load_project(&sqlite, &root).unwrap().video_path,
            text(&video)
        );
        assert_eq!(stored_video_path(&sqlite, &created.id), "live.mp4");

        duckdb.close();
        let (moved, sqlite) = move_project(&root, &sqlite);
        let found = load_project(&sqlite, &moved).unwrap().video_path;
        assert_eq!(found, text(&moved.join("live.mp4")));
        assert!(check_video_exists(found));
    }

    #[test]
    fn a_video_relinked_inside_the_project_is_found_after_a_move() {
        let parent = tempdir().unwrap();
        let (root, db) = project_storing(parent.path(), |_| r"D:\video\live.mp4".into());
        // Another system's path is shown as stored, not joined to the project,
        // and the file of the same name here is not taken for the video.
        assert_eq!(
            load_project(&db, &root).unwrap().video_path,
            r"D:\video\live.mp4"
        );

        let nested = root.join("video").join("half-1.mp4");
        std::fs::create_dir_all(nested.parent().unwrap()).unwrap();
        std::fs::write(&nested, b"not really a video").unwrap();
        db.with_conn(|conn| store_video_path(conn, &root, &text(&nested)))
            .unwrap();
        assert_eq!(stored_video_path(&db, "p"), "video/half-1.mp4");

        let (moved, db) = move_project(&root, &db);
        assert_eq!(
            load_project(&db, &moved).unwrap().video_path,
            text(&moved.join("video").join("half-1.mp4"))
        );
    }

    #[test]
    fn opening_a_project_moves_an_in_project_video_path_to_the_relative_form() {
        let parent = tempdir().unwrap();
        let (root, db) = project_storing(parent.path(), |root| text(&root.join("live.mp4")));
        // An older database can hold a second project; it is not this one's.
        insert_project(&db, "other", "Other", "2024-01-01");
        let others_video = text(&root.join("other.mp4"));
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE projects SET video_path = ?1 WHERE id = 'other'",
                [&others_video],
            )?;
            Ok(())
        })
        .unwrap();
        let before = load_project(&db, &root).unwrap();

        let relativize = || db.with_conn(|conn| relativize_video_path(conn, &root));
        assert!(relativize().unwrap());
        assert_eq!(stored_video_path(&db, "p"), "live.mp4");
        assert_eq!(stored_video_path(&db, "other"), others_video);
        // Nothing the window sees has changed.
        let after = load_project(&db, &root).unwrap();
        assert_eq!(after.video_path, before.video_path);
        assert_eq!(after.updated_at, before.updated_at);
        // Every open runs it; once done there is nothing left to move.
        assert!(!relativize().unwrap());
    }

    #[test]
    fn a_video_path_outside_the_project_is_left_as_stored() {
        let parent = tempdir().unwrap();
        let external = parent.path().canonicalize().unwrap().join("live.mp4");
        std::fs::write(&external, b"not really a video").unwrap();
        let (root, db) = project_storing(parent.path(), |_| text(&external));
        let relativize =
            |db: &SqliteDb, root: &Path| db.with_conn(|conn| relativize_video_path(conn, root));

        assert!(!relativize(&db, &root).unwrap());
        assert_eq!(
            load_project(&db, &root).unwrap().video_path,
            text(&external)
        );

        // A path into the folder the project was in before it moved is outside
        // too: the same-named file here is not taken for the video.
        let former = text(&root.join("live.mp4"));
        db.with_conn(|conn| {
            conn.execute("UPDATE projects SET video_path = ?1", [&former])?;
            Ok(())
        })
        .unwrap();
        let (moved, db) = move_project(&root, &db);
        assert!(!relativize(&db, &moved).unwrap());
        let reported = load_project(&db, &moved).unwrap().video_path;
        assert_eq!(reported, former);
        assert!(!check_video_exists(reported));
    }
}
