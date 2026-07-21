use crate::db::DuckDb;
use crate::db::SqliteDb;
use crate::error::AppResult;
use crate::models::{
    PlayerPhysicalMetrics, Project, TeamDistanceTimeSeries, TrackingFrame, TrackingQcReport,
};
use crate::parsers::csv::parse_csv_tracking;
use crate::utils::path::validate_path;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::Read;
use tauri::{State, Window};

#[tauri::command]
#[specta::specta]
/// Import tracking data from a CSV.
///
/// Returns `true` if new data was actually imported, `false` if the import was
/// skipped because the file hash matches the previously imported one (unchanged
/// data). The frontend uses this to only surface the post-import QC summary when
/// something actually changed.
pub async fn import_tracking_csv(
    _window: Window,
    project_db: State<'_, DuckDb>,
    sqlite: State<'_, SqliteDb>,
    project: Project,
    csv_path: String,
) -> AppResult<bool> {
    let start = std::time::Instant::now();
    log::info!("Starting tracking data import from: {}", csv_path);

    // Validate paths to prevent traversal attacks
    let csv_canonical = validate_path(&csv_path)?;
    let project_dir = validate_path(&project.project_dir)?;
    let sqlite_path = project_dir.join("project.sqlite");
    let csv_path = csv_canonical.to_string_lossy().to_string();

    // 0. Compute File Hash
    let mut file = File::open(&csv_path).map_err(|e| crate::error::AppError::Io(e.to_string()))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0; 65536]; // 64KB buffer
    loop {
        let n = file
            .read(&mut buffer)
            .map_err(|e| crate::error::AppError::Io(e.to_string()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buffer[..n]);
    }
    let result = hasher.finalize();
    let current_hash = format!("{:x}", result);

    // 0.5 Check Existing Hash. The SqliteDb singleton is connected by
    // open_project; if the file is missing we treat it as "no prior
    // import" and skip the hash check.
    if sqlite_path.exists() {
        let existing_hash: Option<String> = sqlite
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT tracking_file_hash FROM projects WHERE id = ?",
                    [&project.id],
                    |row| row.get::<_, Option<String>>(0),
                )
                .map_err(|e| crate::error::AppError::Database(e.to_string()))
            })
            .ok()
            .flatten();

        if let Some(hash) = existing_hash {
            if hash == current_hash {
                log::info!(
                    "Tracking data unchanged (hash match), skipping import. Time: {:.2?}",
                    start.elapsed()
                );
                return Ok(false);
            }
        }
    }

    // 1. Parse CSV
    let frames = parse_csv_tracking(&csv_path)?;

    let parse_duration = start.elapsed();
    log::info!("Parsed {} frames in {:.2?}", frames.len(), parse_duration);

    // 2. Insert into DB (bulk) — timestamps are normalized, returns base epoch
    let db_start = std::time::Instant::now();
    let epoch = project_db.insert_tracking_data(&project.id, &frames)?;

    let db_duration = db_start.elapsed();
    log::info!("Inserted tracking data into DB in {:.2?}", db_duration);

    // 3. Update Hash and tracking_epoch in SQLite
    if sqlite_path.exists() {
        let _ = sqlite.with_conn(|conn| {
            conn.execute(
                "UPDATE projects SET tracking_file_hash = ?, tracking_epoch = ? WHERE id = ?",
                rusqlite::params![current_hash, epoch, project.id],
            )
            .map_err(|e| crate::error::AppError::Database(e.to_string()))?;
            Ok(())
        });
    }

    log::info!("Total import time: {:.2?}", start.elapsed());

    // 4. Notify Frontend — new data was imported.
    Ok(true)
}

#[tauri::command]
#[specta::specta]
pub async fn get_frame_at_timestamp(
    project_db: State<'_, DuckDb>,
    project_id: String,
    timestamp: f64,
) -> AppResult<Option<TrackingFrame>> {
    project_db.get_frame_at_timestamp(&project_id, timestamp)
}

#[tauri::command]
#[specta::specta]
pub async fn load_tracking_data(
    project_db: State<'_, DuckDb>,
    project_id: String,
) -> AppResult<Vec<TrackingFrame>> {
    log::info!("Loading all tracking frames for project: {}", project_id);
    let frames = project_db.get_all_tracking_frames(&project_id)?;
    // Break down by source so users aren't surprised by leftover AI-tracking
    // rows ("I never imported a CSV!"). CSV-imported and AI-generated rows
    // share the same table — they're partitioned by the `source` column.
    let source_breakdown = project_db.count_tracking_frames_by_source(&project_id)?;
    log::info!(
        "Loaded {} tracking frames (by source: {})",
        frames.len(),
        format_source_breakdown(&source_breakdown),
    );
    Ok(frames)
}

fn format_source_breakdown(rows: &[(String, i64)]) -> String {
    if rows.is_empty() {
        return "none".into();
    }
    rows.iter()
        .map(|(src, n)| format!("{src}={n}"))
        .collect::<Vec<_>>()
        .join(", ")
}

#[tauri::command]
#[specta::specta]
pub async fn compute_physical_metrics(
    project_db: State<'_, DuckDb>,
    project_id: String,
    time_ranges: Option<Vec<(f64, f64)>>,
) -> AppResult<Vec<PlayerPhysicalMetrics>> {
    log::info!(
        "Computing physical metrics for project: {}, time_ranges: {:?}",
        project_id,
        time_ranges.as_ref().map(|r| r.len())
    );
    let start = std::time::Instant::now();
    let metrics = project_db.compute_physical_metrics(&project_id, time_ranges)?;
    log::info!(
        "Computed metrics for {} players in {:.2?}",
        metrics.len(),
        start.elapsed()
    );
    Ok(metrics)
}

#[tauri::command]
#[specta::specta]
pub async fn compute_tracking_qc(
    project_db: State<'_, DuckDb>,
    project_id: String,
) -> AppResult<TrackingQcReport> {
    log::info!("Computing tracking QC report for project: {}", project_id);
    let start = std::time::Instant::now();
    let report = project_db.compute_tracking_qc(&project_id)?;
    log::info!(
        "Computed QC for {} players / {} frames in {:.2?}",
        report.num_players,
        report.total_frames,
        start.elapsed()
    );
    Ok(report)
}

#[tauri::command]
#[specta::specta]
pub async fn compute_team_distance_timeline(
    project_db: State<'_, DuckDb>,
    project_id: String,
) -> AppResult<Vec<TeamDistanceTimeSeries>> {
    log::info!(
        "Computing team distance timeline for project: {}",
        project_id
    );
    let start = std::time::Instant::now();
    let timeline = project_db.compute_team_distance_timeline(&project_id)?;
    log::info!(
        "Computed {} timeline points in {:.2?}",
        timeline.len(),
        start.elapsed()
    );
    Ok(timeline)
}
