use crate::db::DuckDb;
use crate::db::SqliteDb;
use crate::error::AppResult;
use crate::models::{
    PlayerPhysicalMetrics, Project, ProviderAnalysisData, TeamDistanceTimeSeries,
    TrackedGoalkeepers, TrackedPlayer, TrackedPlayerPoint, TrackingExtent, TrackingFrame,
    TrackingQcReport, TrackingWindow,
};
use crate::parsers::csv::{csv_has_ball_coordinates, parse_csv_tracking};
use crate::utils::path::validate_path;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::Read;
use tauri::{State, Window};

const TRACKING_IMPORT_VERSION: i64 = 2;

fn imported_tracking_is_healthy(
    player_rows: i64,
    distinct_frames: i64,
    ball_rows: i64,
    csv_has_ball: bool,
) -> bool {
    player_rows > 0 && distinct_frames > 0 && (!csv_has_ball || ball_rows > 0)
}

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
        let existing_import: Option<(Option<String>, i64)> = sqlite
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT tracking_file_hash, COALESCE(tracking_import_version, 0)
                     FROM projects WHERE id = ?",
                    [&project.id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .map_err(|e| crate::error::AppError::Database(e.to_string()))
            })
            .ok();

        if let Some((Some(hash), version)) = existing_import {
            if hash == current_hash && version == TRACKING_IMPORT_VERSION {
                let csv_has_ball = csv_has_ball_coordinates(&csv_path)?;
                let (player_rows, distinct_frames, ball_rows) =
                    project_db.imported_tracking_summary(&project.id)?;
                if imported_tracking_is_healthy(
                    player_rows,
                    distinct_frames,
                    ball_rows,
                    csv_has_ball,
                ) {
                    log::info!(
                        "Tracking data unchanged and healthy (hash/version match), skipping import. Time: {:.2?}",
                        start.elapsed()
                    );
                    return Ok(false);
                }
                log::info!(
                    "Tracking hash matches but persisted provider data is incomplete; rebuilding \
                     (players={player_rows}, frames={distinct_frames}, balls={ball_rows}, \
                     csv_has_ball={csv_has_ball})"
                );
            } else if hash == current_hash {
                log::info!(
                    "Tracking hash matches but importer version changed ({version} -> \
                     {TRACKING_IMPORT_VERSION}); rebuilding"
                );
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
    log_tracking_data_summary(&project_db, &project.id, frames.len());

    // 3. Update Hash and tracking_epoch in SQLite
    if sqlite_path.exists() {
        sqlite.with_conn(|conn| {
            conn.execute(
                "UPDATE projects
                 SET tracking_file_hash = ?, tracking_epoch = ?, tracking_import_version = ?
                 WHERE id = ?",
                rusqlite::params![current_hash, epoch, TRACKING_IMPORT_VERSION, project.id],
            )
            .map_err(|e| crate::error::AppError::Database(e.to_string()))?;
            Ok(())
        })?;
    }

    log::info!("Total import time: {:.2?}", start.elapsed());

    // 4. Notify Frontend — new data was imported.
    Ok(true)
}

#[cfg(test)]
mod import_health_tests {
    use super::imported_tracking_is_healthy;

    #[test]
    fn matching_hash_is_not_healthy_when_declared_ball_data_is_missing() {
        assert!(!imported_tracking_is_healthy(100, 10, 0, true));
    }

    #[test]
    fn provider_without_ball_columns_can_be_healthy() {
        assert!(imported_tracking_is_healthy(100, 10, 0, false));
    }

    #[test]
    fn empty_provider_data_is_never_healthy() {
        assert!(!imported_tracking_is_healthy(0, 0, 0, false));
    }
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

/// Time span and frame count of the active tracking dataset.
///
/// Consumers that only need the match extent read this instead of loading
/// frames, so opening a project no longer scales with match length.
#[tauri::command]
#[specta::specta]
pub async fn load_tracking_extent(
    project_db: State<'_, DuckDb>,
    project_id: String,
) -> AppResult<Option<TrackingExtent>> {
    let started = std::time::Instant::now();
    let extent = project_db.tracking_extent(&project_id)?;
    let frame_count = extent
        .as_ref()
        .map(|extent| extent.frame_count as usize)
        .unwrap_or_default();
    log::info!(
        "Tracking extent resolved in {:.1?} (dataset_frames={frame_count})",
        started.elapsed()
    );
    Ok(extent)
}

/// Log dataset and AI-isolation diagnostics.
///
/// These scan whole tables and are not needed to draw a frame, so the frontend
/// calls this only after the first tracking window is resident — on a real
/// 25 Hz project the AI-row scan alone cost ~2 s of the project-open path.
#[tauri::command]
#[specta::specta]
pub async fn log_tracking_diagnostics(
    project_db: State<'_, DuckDb>,
    project_id: String,
) -> AppResult<()> {
    let extent = project_db.tracking_extent(&project_id)?;
    let frame_count = extent
        .map(|extent| extent.frame_count as usize)
        .unwrap_or_default();
    log_tracking_data_summary(&project_db, &project_id, frame_count);
    Ok(())
}

/// Tracking frames covering a bounded time range, plus the neighbouring frames
/// needed to interpolate across the window edges.
#[tauri::command]
#[specta::specta]
pub async fn load_tracking_window(
    project_db: State<'_, DuckDb>,
    project_id: String,
    start_timestamp: f64,
    end_timestamp: f64,
) -> AppResult<TrackingWindow> {
    let started = std::time::Instant::now();
    let window = project_db.get_tracking_window(&project_id, start_timestamp, end_timestamp)?;
    log::info!(
        "Tracking window [{start_timestamp:.1}, {end_timestamp:.1}] resolved in {:.1?} \
         ({} frames)",
        started.elapsed(),
        window.frames.len()
    );
    Ok(window)
}

/// Distinct players in the active tracking dataset.
#[tauri::command]
#[specta::specta]
pub async fn load_tracked_players(
    project_db: State<'_, DuckDb>,
    project_id: String,
) -> AppResult<Vec<TrackedPlayer>> {
    project_db.tracked_players(&project_id)
}

/// Every recorded position of one player, for heatmaps.
#[tauri::command]
#[specta::specta]
pub async fn load_player_track(
    project_db: State<'_, DuckDb>,
    project_id: String,
    team_id: String,
    player_id: String,
) -> AppResult<Vec<TrackedPlayerPoint>> {
    project_db.player_track(&project_id, &team_id, &player_id)
}

/// Legacy CSV frames that carry event attributes. Empty for native datasets,
/// whose events come from `load_active_provider_analysis_data`.
#[tauri::command]
#[specta::specta]
pub async fn load_legacy_event_frames(
    project_db: State<'_, DuckDb>,
    project_id: String,
) -> AppResult<Vec<TrackingFrame>> {
    project_db.legacy_event_frames(&project_id)
}

/// Goalkeeper identities derived from the whole dataset.
#[tauri::command]
#[specta::specta]
pub async fn load_tracked_goalkeepers(
    project_db: State<'_, DuckDb>,
    project_id: String,
) -> AppResult<TrackedGoalkeepers> {
    project_db.tracked_goalkeepers(&project_id)
}

#[tauri::command]
#[specta::specta]
pub async fn load_active_provider_analysis_data(
    project_db: State<'_, DuckDb>,
    project_id: String,
) -> AppResult<Option<ProviderAnalysisData>> {
    project_db.active_provider_analysis_data(&project_id)
}

fn log_tracking_data_summary(project_db: &DuckDb, project_id: &str, dataset_frames: usize) {
    match project_db.imported_tracking_summary(project_id) {
        // Ball coverage is per dataset frame. Dividing by the frames that have
        // player rows reports impossible percentages when a provider records
        // ball-only frames (warm-up, half-time, post-match).
        Ok((player_rows, frames_with_players, ball_rows)) => {
            let denominator = if dataset_frames > 0 {
                dataset_frames as i64
            } else {
                frames_with_players
            };
            let coverage = if denominator > 0 {
                ball_rows as f64 / denominator as f64 * 100.0
            } else {
                0.0
            };
            log::info!(
                "Imported provider tracking: dataset_frames={dataset_frames}, \
                 provider_player_rows={player_rows}, \
                 provider_frames_with_players={frames_with_players}, \
                 provider_ball_rows={ball_rows}, provider_ball_coverage={coverage:.1}%"
            );
        }
        Err(error) => {
            log::warn!("Could not collect imported tracking diagnostics: {error}");
        }
    }

    match project_db.ai_tracking_rows_by_video(project_id) {
        Ok(rows) if rows.is_empty() => {
            log::info!("Per-video AI tracking rows: none");
        }
        Ok(rows) => {
            let summary = rows
                .iter()
                .map(|(video_id, source, count)| format!("{video_id}:{source}={count}"))
                .collect::<Vec<_>>()
                .join(", ");
            log::info!("Per-video AI tracking rows (excluded from Pitch): {summary}");
        }
        Err(error) => {
            log::warn!("Could not collect AI tracking diagnostics: {error}");
        }
    }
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
