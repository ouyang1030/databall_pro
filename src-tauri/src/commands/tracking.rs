use crate::commands::blocking;
use crate::db::DuckDb;
use crate::error::AppResult;
use crate::models::{
    PlayerPassages, PlayerPhysicalMetrics, ProviderAnalysisData, TeamDistanceTimeSeries,
    TrackedGoalkeepers, TrackedPlayer, TrackedPlayerPoint, TrackingExtent, TrackingQcReport,
    TrackingWindow, ZoneStretch,
};
use tauri::AppHandle;

// Every command here queries DuckDB, and every one of those queries costs what
// the match is long. They therefore run through `blocking::with`, which hands
// the body to the blocking pool instead of parking a tokio worker for its
// duration — see `commands/blocking.rs` and `docs/developer/tauri-commands.md`.

/// Whether this project's only tracking data predates the provider pipeline.
///
/// True means the Pitch is blank because the rows cannot be read, not because
/// nothing was ever imported — a distinction the user needs, since only the
/// former is fixed by re-importing the source files.
#[tauri::command]
#[specta::specta]
pub async fn has_unreadable_pre_pipeline_tracking(
    app: AppHandle,
    project_id: String,
) -> AppResult<bool> {
    blocking::with(app, move |db: &DuckDb| {
        db.has_unreadable_pre_pipeline_tracking(&project_id)
    })
    .await
}

/// Time span and frame count of the active tracking dataset.
///
/// Consumers that only need the match extent read this instead of loading
/// frames, so opening a project no longer scales with match length.
#[tauri::command]
#[specta::specta]
pub async fn load_tracking_extent(
    app: AppHandle,
    project_id: String,
) -> AppResult<Option<TrackingExtent>> {
    blocking::with(app, move |db: &DuckDb| {
        let started = std::time::Instant::now();
        let extent = db.tracking_extent(&project_id)?;
        let frame_count = extent
            .as_ref()
            .map(|extent| extent.frame_count as usize)
            .unwrap_or_default();
        log::info!(
            "Tracking extent resolved in {:.1?} (dataset_frames={frame_count})",
            started.elapsed()
        );
        Ok(extent)
    })
    .await
}

/// Log dataset and AI-isolation diagnostics.
///
/// These scan whole tables and are not needed to draw a frame, so the frontend
/// calls this only after the first tracking window is resident — on a real
/// 25 Hz project the AI-row scan alone cost ~2 s of the project-open path.
#[tauri::command]
#[specta::specta]
pub async fn log_tracking_diagnostics(app: AppHandle, project_id: String) -> AppResult<()> {
    blocking::with(app, move |db: &DuckDb| {
        let extent = db.tracking_extent(&project_id)?;
        let frame_count = extent
            .map(|extent| extent.frame_count as usize)
            .unwrap_or_default();
        log_tracking_data_summary(db, &project_id, frame_count);
        Ok(())
    })
    .await
}

/// Tracking frames covering a bounded time range, plus the neighbouring frames
/// needed to interpolate across the window edges.
#[tauri::command]
#[specta::specta]
pub async fn load_tracking_window(
    app: AppHandle,
    project_id: String,
    start_timestamp: f64,
    end_timestamp: f64,
) -> AppResult<TrackingWindow> {
    blocking::with(app, move |db: &DuckDb| {
        let started = std::time::Instant::now();
        let window = db.get_tracking_window(&project_id, start_timestamp, end_timestamp)?;
        log::info!(
            "Tracking window [{start_timestamp:.1}, {end_timestamp:.1}] resolved in {:.1?} \
             ({} frames)",
            started.elapsed(),
            window.frames.len()
        );
        Ok(window)
    })
    .await
}

/// Distinct players in the active tracking dataset.
#[tauri::command]
#[specta::specta]
pub async fn load_tracked_players(
    app: AppHandle,
    project_id: String,
) -> AppResult<Vec<TrackedPlayer>> {
    blocking::with(app, move |db: &DuckDb| db.tracked_players(&project_id)).await
}

/// Every recorded position of one player, for heatmaps.
#[tauri::command]
#[specta::specta]
pub async fn load_player_track(
    app: AppHandle,
    project_id: String,
    team_id: String,
    player_id: String,
) -> AppResult<Vec<TrackedPlayerPoint>> {
    blocking::with(app, move |db: &DuckDb| {
        db.player_track(&project_id, &team_id, &player_id)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn load_tracked_goalkeepers(
    app: AppHandle,
    project_id: String,
) -> AppResult<TrackedGoalkeepers> {
    blocking::with(app, move |db: &DuckDb| db.tracked_goalkeepers(&project_id)).await
}

#[tauri::command]
#[specta::specta]
pub async fn load_active_provider_analysis_data(
    app: AppHandle,
    project_id: String,
) -> AppResult<Option<ProviderAnalysisData>> {
    blocking::with(app, move |db: &DuckDb| {
        db.active_provider_analysis_data(&project_id)
    })
    .await
}

pub(crate) fn calculate_ball_coverage(
    dataset_frames: usize,
    frames_with_players: i64,
    ball_rows: i64,
) -> f64 {
    let denominator = (dataset_frames as i64)
        .max(frames_with_players)
        .max(ball_rows);
    if denominator > 0 {
        (ball_rows as f64 / denominator as f64 * 100.0).min(100.0)
    } else {
        0.0
    }
}

fn log_tracking_data_summary(project_db: &DuckDb, project_id: &str, dataset_frames: usize) {
    match project_db.imported_tracking_summary(project_id) {
        // Ball coverage is per dataset frame. Dividing by the frames that have
        // player rows reports impossible percentages when a provider records
        // ball-only frames (warm-up, half-time, post-match).
        Ok((player_rows, frames_with_players, ball_rows)) => {
            let coverage = calculate_ball_coverage(dataset_frames, frames_with_players, ball_rows);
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
pub async fn analyze_player(
    app: AppHandle,
    project_id: String,
    request: crate::db::player_analysis::PlayerAnalysisRequest,
) -> AppResult<crate::db::player_analysis::PlayerAnalysis> {
    blocking::with(app, move |db: &DuckDb| {
        db.analyze_player(&project_id, request)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn compute_physical_metrics(
    app: AppHandle,
    project_id: String,
    time_ranges: Option<Vec<(f64, f64)>>,
) -> AppResult<Vec<PlayerPhysicalMetrics>> {
    blocking::with(app, move |db: &DuckDb| {
        log::info!(
            "Computing physical metrics for project: {}, time_ranges: {:?}",
            project_id,
            time_ranges.as_ref().map(|r| r.len())
        );
        let start = std::time::Instant::now();
        let metrics = db.compute_physical_metrics(&project_id, time_ranges)?;
        log::info!(
            "Computed metrics for {} players in {:.2?}",
            metrics.len(),
            start.elapsed()
        );
        Ok(metrics)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn compute_peak_passages(
    app: AppHandle,
    project_id: String,
    time_range: Option<(f64, f64)>,
) -> AppResult<Vec<PlayerPassages>> {
    blocking::with(app, move |db: &DuckDb| {
        let start = std::time::Instant::now();
        let players = db.compute_peak_passages(&project_id, time_range)?;
        log::info!(
            "Computed passages of {} players in {:.2?}",
            players.len(),
            start.elapsed()
        );
        Ok(players)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn compute_zone_timeline(
    app: AppHandle,
    project_id: String,
    player_id: String,
    team_id: String,
    time_range: Option<(f64, f64)>,
) -> AppResult<Vec<ZoneStretch>> {
    blocking::with(app, move |db: &DuckDb| {
        db.compute_zone_timeline(&project_id, &player_id, &team_id, time_range)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn compute_tracking_qc(
    app: AppHandle,
    project_id: String,
) -> AppResult<TrackingQcReport> {
    blocking::with(app, move |db: &DuckDb| {
        log::info!("Computing tracking QC report for project: {project_id}");
        let start = std::time::Instant::now();
        let report = db.compute_tracking_qc(&project_id)?;
        log::info!(
            "Computed QC for {} players / {} frames in {:.2?}",
            report.num_players,
            report.total_frames,
            start.elapsed()
        );
        Ok(report)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn compute_team_distance_timeline(
    app: AppHandle,
    project_id: String,
) -> AppResult<Vec<TeamDistanceTimeSeries>> {
    blocking::with(app, move |db: &DuckDb| {
        log::info!("Computing team distance timeline for project: {project_id}");
        let start = std::time::Instant::now();
        let timeline = db.compute_team_distance_timeline(&project_id)?;
        log::info!(
            "Computed {} timeline points in {:.2?}",
            timeline.len(),
            start.elapsed()
        );
        Ok(timeline)
    })
    .await
}

#[cfg(test)]
mod ball_coverage_tests {
    use super::calculate_ball_coverage;

    #[test]
    fn ball_coverage_never_exceeds_100_percent_when_ball_rows_exceed_player_frames() {
        assert_eq!(calculate_ball_coverage(146253, 146180, 168826), 100.0);
    }

    #[test]
    fn ball_coverage_calculates_correct_percentage() {
        assert_eq!(calculate_ball_coverage(1000, 900, 500), 50.0);
    }

    #[test]
    fn ball_coverage_handles_zero_frames() {
        assert_eq!(calculate_ball_coverage(0, 0, 0), 0.0);
    }
}
