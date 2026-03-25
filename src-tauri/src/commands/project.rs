//! Project commands
//!
//! Tauri commands for project creation and management.

use std::fs;
use std::path::PathBuf;
use uuid::Uuid;

use crate::db::{DuckDb, SqliteDb};
use crate::error::{AppError, AppResult};
use crate::models::{CreateProjectInput, Project};

/// Marker file name to identify research project folders
const PROJECT_MARKER: &str = ".research-project";

/// Create a new research project
///
/// Creates folder structure, initializes databases, and stores project metadata.
use tauri::State;

// ... imports

/// Create a new research project
///
/// Creates folder structure, initializes databases, and stores project metadata.
#[tauri::command]
#[specta::specta]
pub async fn create_project(
    duckdb: State<'_, DuckDb>,
    input: CreateProjectInput,
) -> AppResult<Project> {
    let project_dir = PathBuf::from(&input.project_dir);

    // Validate inputs
    if input.name.trim().is_empty() {
        return Err(AppError::Validation("Project name cannot be empty".into()));
    }

    if !PathBuf::from(&input.video_path).exists() {
        return Err(AppError::FileNotFound(format!(
            "Video file not found: {}",
            input.video_path
        )));
    }

    // Create project directory if it doesn't exist
    fs::create_dir_all(&project_dir)?;

    // Generate project ID
    let project_id = Uuid::new_v4().to_string();
    let now = chrono_now();

    // Create marker file
    let marker_path = project_dir.join(PROJECT_MARKER);
    fs::write(&marker_path, &project_id)?;

    // Copy coding scheme if provided
    let scheme_dest = if let Some(ref scheme_path) = input.scheme_path {
        let src_path = PathBuf::from(scheme_path);
        if !src_path.exists() {
            return Err(AppError::FileNotFound(format!(
                "Coding scheme not found: {}",
                scheme_path
            )));
        }
        let dest_path = project_dir.join("coding-scheme.json");
        fs::copy(&src_path, &dest_path)?;
        Some(dest_path.to_string_lossy().to_string())
    } else {
        None
    };

    // Initialize SQLite database
    let sqlite_path = project_dir.join("project.sqlite");
    let sqlite_db = SqliteDb::open(&sqlite_path)?;
    sqlite_db.init_schema()?;

    // Insert project metadata
    sqlite_db.connection().execute(
        "INSERT INTO projects (id, name, video_path, scheme_path, sync_offset_ms, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, 0, ?5, ?5)",
        rusqlite::params![project_id, input.name, input.video_path, scheme_dest, now],
    )?;

    // Initialize DuckDB database (empty tables for tracking data)
    let duckdb_path = project_dir.join("project-tracking.duckdb");
    // Use the managed state to connect and init
    duckdb.connect(&duckdb_path)?;
    duckdb.init_schema()?;

    log::info!("Created project '{}' at {:?}", input.name, project_dir);

    Ok(Project {
        id: project_id,
        name: input.name,
        video_path: input.video_path,
        project_dir: input.project_dir,
        scheme_path: scheme_dest,
        sync_offset_ms: 0i32,
        drift_rate: 1.0,
        created_at: now.clone(),
        updated_at: now,
        last_video_time: 0.0,
        last_zoom: 20.0,
        author: None,
        description: None,
        keywords: None,
    })
}

/// Open an existing project from a directory
#[tauri::command]
#[specta::specta]
pub async fn open_project(
    app: tauri::AppHandle,
    duckdb: State<'_, DuckDb>,
    project_dir: String,
) -> AppResult<Project> {
    let project_dir = PathBuf::from(&project_dir);

    log::info!("Attempting to open project at: {:?}", project_dir);

    // Check for marker file
    let marker_path = project_dir.join(PROJECT_MARKER);
    if !marker_path.exists() {
        log::error!("Marker file missing at {:?}", marker_path);
        return Err(AppError::Validation(
            "Not a valid research project folder".into(),
        ));
    }

    // Open SQLite database
    let sqlite_path = project_dir.join("project.sqlite");
    if !sqlite_path.exists() {
        log::error!("SQLite DB missing at {:?}", sqlite_path);
        return Err(AppError::FileNotFound("Project database not found".into()));
    }

    log::info!("Opening SQLite connection...");
    let sqlite_db = SqliteDb::open(&sqlite_path)?;
    log::info!("SQLite connection opened. Initializing schema...");

    // Run schema migrations (IF NOT EXISTS makes this safe for existing databases)
    sqlite_db.init_schema()?;
    log::info!("SQLite schema initialized.");

    // Connect managed DuckDB
    let duckdb_path = project_dir.join("project-tracking.duckdb");
    log::info!("Connecting to DuckDB at {:?}...", duckdb_path);
    // Connect to it (it might typically exist, or be created if missing)
    duckdb.connect(&duckdb_path)?;
    // Ensure schema exists (safe if already exists)
    duckdb.init_schema()?;
    log::info!("DuckDB connected and initialized.");

    let project_dir_str = project_dir.to_string_lossy().to_string();

    // Load project metadata
    log::info!("Loading project metadata from SQLite...");
    let project: Project = sqlite_db.connection().query_row(
        "SELECT id, name, video_path, scheme_path, sync_offset_ms, drift_rate, created_at, updated_at, last_video_time, last_zoom, author, description, keywords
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
                drift_rate: row.get(5).unwrap_or(1.0),
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
                last_video_time: row.get(8).unwrap_or(0.0),
                last_zoom: row.get(9).unwrap_or(20.0),
                author: row.get(10).ok(),
                description: row.get(11).ok(),
                keywords: row.get(12).ok(),
            })
        },
    )?;
    log::info!("Metadata loaded for project: {}", project.name);

    // Save to global preferences (Auto-Save Session)
    // We ignore errors here as it shouldn't block opening the project
    let _ = (async {
        use crate::commands::preferences::{load_preferences, save_preferences};
        if let Ok(mut prefs) = load_preferences(app.clone()).await {
            prefs.last_project_path = Some(project_dir_str.clone());

            // Save
            if let Err(e) = save_preferences(app, prefs).await {
                log::warn!("Failed to save last_project_path: {}", e);
            }
        }
    })
    .await;

    log::info!("Opened project '{}' from {:?}", project.name, project_dir);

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
    project_dir: String,
    new_video_path: String,
) -> AppResult<Project> {
    let project_dir = PathBuf::from(&project_dir);

    // Validate new video path exists
    if !PathBuf::from(&new_video_path).exists() {
        return Err(AppError::FileNotFound(format!(
            "Video file not found: {}",
            new_video_path
        )));
    }

    // Check for marker file
    let marker_path = project_dir.join(PROJECT_MARKER);
    if !marker_path.exists() {
        return Err(AppError::Validation(
            "Not a valid research project folder".into(),
        ));
    }

    // Open SQLite database
    let sqlite_path = project_dir.join("project.sqlite");
    if !sqlite_path.exists() {
        return Err(AppError::FileNotFound("Project database not found".into()));
    }

    let sqlite_db = SqliteDb::open(&sqlite_path)?;
    let now = chrono_now();

    // Update video path
    sqlite_db.connection().execute(
        "UPDATE projects SET video_path = ?1, updated_at = ?2",
        rusqlite::params![new_video_path, now],
    )?;

    let project_dir_str = project_dir.to_string_lossy().to_string();

    // Load updated project metadata
    let project: Project = sqlite_db.connection().query_row(
        "SELECT id, name, video_path, scheme_path, sync_offset_ms, drift_rate, created_at, updated_at, last_video_time, last_zoom, author, description, keywords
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
                drift_rate: row.get(5).unwrap_or(1.0),
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
                last_video_time: row.get(8).unwrap_or(0.0),
                last_zoom: row.get(9).unwrap_or(20.0),
                author: row.get(10).ok(),
                description: row.get(11).ok(),
                keywords: row.get(12).ok(),
            })
        },
    )?;

    log::info!(
        "Updated video path for project '{}' to: {}",
        project.name,
        new_video_path
    );

    Ok(project)
}

/// Update the sync parameters (offset and drift rate) for a project
#[tauri::command]
#[specta::specta]
pub async fn update_project_sync_offset(
    project_dir: String,
    offset_ms: i32,
    drift_rate: Option<f64>,
) -> AppResult<Project> {
    let project_dir = PathBuf::from(&project_dir);

    // Check for marker file
    let marker_path = project_dir.join(PROJECT_MARKER);
    if !marker_path.exists() {
        return Err(AppError::Validation(
            "Not a valid research project folder".into(),
        ));
    }

    // Open SQLite database
    let sqlite_path = project_dir.join("project.sqlite");
    if !sqlite_path.exists() {
        return Err(AppError::FileNotFound("Project database not found".into()));
    }

    let sqlite_db = SqliteDb::open(&sqlite_path)?;
    let now = chrono_now();

    // Update sync offset and drift rate
    let drift = drift_rate.unwrap_or(1.0);
    sqlite_db.connection().execute(
        "UPDATE projects SET sync_offset_ms = ?1, drift_rate = ?2, updated_at = ?3",
        rusqlite::params![offset_ms, drift, now],
    )?;

    let project_dir_str = project_dir.to_string_lossy().to_string();

    // Load updated project metadata
    let project: Project = sqlite_db.connection().query_row(
        "SELECT id, name, video_path, scheme_path, sync_offset_ms, drift_rate, created_at, updated_at, last_video_time, last_zoom, author, description, keywords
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
                drift_rate: row.get(5).unwrap_or(1.0),
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
                last_video_time: row.get(8).unwrap_or(0.0),
                last_zoom: row.get(9).unwrap_or(20.0),
                author: row.get(10).ok(),
                description: row.get(11).ok(),
                keywords: row.get(12).ok(),
            })
        },
    )?;

    log::info!(
        "Updated sync params for project '{}': offset={}ms, drift={}",
        project.name,
        offset_ms,
        drift
    );

    Ok(project)
}

/// Update the project state (last video time, zoom)
///
/// Called periodically or on pause to save session state.
#[tauri::command]
#[specta::specta]
pub async fn update_project_state(
    project_dir: String,
    video_time: f64,
    zoom: f64,
) -> AppResult<()> {
    let project_dir = PathBuf::from(&project_dir);

    // Open SQLite database
    let sqlite_path = project_dir.join("project.sqlite");
    // We assume project exists if this is called (it's active)
    if !sqlite_path.exists() {
        return Err(AppError::FileNotFound("Project database not found".into()));
    }

    let sqlite_db = SqliteDb::open(&sqlite_path)?;
    let now = chrono_now();

    sqlite_db.connection().execute(
        "UPDATE projects SET last_video_time = ?1, last_zoom = ?2, updated_at = ?3",
        rusqlite::params![video_time, zoom, now],
    )?;

    Ok(())
}

/// Update project metadata (Author, Description, Keywords)
#[tauri::command]
#[specta::specta]
pub async fn update_project_metadata(
    project_dir: String,
    author: Option<String>,
    description: Option<String>,
    keywords: Option<String>,
) -> AppResult<Project> {
    let project_dir = PathBuf::from(&project_dir);
    let sqlite_path = project_dir.join("project.sqlite");

    if !sqlite_path.exists() {
        return Err(AppError::FileNotFound("Project database not found".into()));
    }

    let sqlite_db = SqliteDb::open(&sqlite_path)?;
    let now = chrono_now();

    sqlite_db.connection().execute(
        "UPDATE projects SET author = ?1, description = ?2, keywords = ?3, updated_at = ?4",
        rusqlite::params![author, description, keywords, now],
    )?;

    let project_dir_str = project_dir.to_string_lossy().to_string();

    let project: Project = sqlite_db.connection().query_row(
        "SELECT id, name, video_path, scheme_path, sync_offset_ms, drift_rate, created_at, updated_at, last_video_time, last_zoom, author, description, keywords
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
                drift_rate: row.get(5).unwrap_or(1.0),
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
                last_video_time: row.get(8).unwrap_or(0.0),
                last_zoom: row.get(9).unwrap_or(20.0),
                author: row.get(10).ok(),
                description: row.get(11).ok(),
                keywords: row.get(12).ok(),
            })
        },
    )?;

    log::info!("Updated metadata for project '{}'", project.name);
    Ok(project)
}

/// Get current ISO 8601 timestamp
fn chrono_now() -> String {
    // Using a simple format since we don't have chrono crate
    // In production, use chrono::Utc::now().to_rfc3339()
    use std::time::{SystemTime, UNIX_EPOCH};
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let secs = duration.as_secs();
    // Simple ISO-like format: seconds since epoch as string
    // TODO: Add chrono crate for proper formatting
    format!("{}", secs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[tokio::test]
    async fn test_update_project_metadata() {
        // Setup
        let dir = tempdir().unwrap();
        let project_dir = dir.path().to_str().unwrap().to_string();
        let sqlite_path = dir.path().join("project.sqlite");

        let db = SqliteDb::open(&sqlite_path).unwrap();
        db.init_schema().unwrap();

        // Create initial project
        db.connection().execute(
            "INSERT INTO projects (id, name, video_path, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
            rusqlite::params!["p1", "Test Project", "/tmp/video.mp4", "2023-01-01"],
        ).unwrap();

        // Test Update
        let result = update_project_metadata(
            project_dir.clone(),
            Some("Dr. Tester".to_string()),
            Some("A test project".to_string()),
            Some("tag1, tag2".to_string()),
        )
        .await
        .unwrap();

        // Verify Return
        assert_eq!(result.author.as_deref(), Some("Dr. Tester"));
        assert_eq!(result.description.as_deref(), Some("A test project"));
        assert_eq!(result.keywords.as_deref(), Some("tag1, tag2"));

        // Verify Persistence
        let project: Project = db
            .connection()
            .query_row(
                "SELECT author, description, keywords FROM projects WHERE id = 'p1'",
                [],
                |row| {
                    Ok(Project {
                        id: "p1".to_string(), // dummy
                        name: "".to_string(),
                        video_path: "".to_string(),
                        project_dir: "".to_string(),
                        scheme_path: None,
                        sync_offset_ms: 0,
                        drift_rate: 1.0,
                        created_at: "".to_string(),
                        updated_at: "".to_string(),
                        last_video_time: 0.0,
                        last_zoom: 0.0,
                        author: row.get(0).ok(),
                        description: row.get(1).ok(),
                        keywords: row.get(2).ok(),
                    })
                },
            )
            .unwrap();

        assert_eq!(project.author.as_deref(), Some("Dr. Tester"));
    }
}
