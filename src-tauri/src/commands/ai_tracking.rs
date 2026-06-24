//! AI tracking sidecar commands.

use crate::db::{AiTrackedFrame, AiTrackingCheckpoint, DuckDb, SqliteDb};
use crate::error::{AppError, AppResult};
use crate::sidecar::protocol::{
    CalibrationKeyframePayload, CalibrationPayload, SidecarMessage, TrackedFrame,
};
use crate::sidecar::queue::{JobStatus, QueuedJob};
use crate::sidecar::SidecarManager;
use crate::utils::path::validate_path;
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::{specta, Type};
use tauri::{AppHandle, Emitter, Manager, State, Window};
use tokio::time::{timeout, Duration};
use uuid::Uuid;

const SCENE_CUT_TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AICapability {
    pub supported: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StartAITrackingRequest {
    pub project_id: String,
    pub video_id: String,
    pub video_path: String,
    pub calibration_id: String,
    pub frame_skip: u32,
}

#[tauri::command]
#[specta]
pub fn detect_ai_capability() -> AICapability {
    if std::env::consts::OS == "macos" && std::env::consts::ARCH != "aarch64" {
        return AICapability {
            supported: false,
            reason: Some("AI tracking requires an Apple Silicon Mac.".into()),
        };
    }

    AICapability {
        supported: true,
        reason: None,
    }
}

#[tauri::command]
#[specta]
pub async fn start_ai_tracking(
    window: Window,
    manager: State<'_, SidecarManager>,
    sqlite: State<'_, SqliteDb>,
    request: StartAITrackingRequest,
) -> AppResult<String> {
    let video_path = validate_path(&request.video_path)?;
    let calibration_payload = load_calibration_payload(&sqlite, &request.calibration_id)?;
    let job_id = Uuid::new_v4().to_string();
    let job = QueuedJob {
        job_id: job_id.clone(),
        project_id: request.project_id.clone(),
        video_id: request.video_id.clone(),
        video_path: video_path.to_string_lossy().to_string(),
        calibration_id: request.calibration_id.clone(),
        frame_skip: request.frame_skip.max(1),
        window_label: window.label().to_string(),
        queued_at: Utc::now().to_rfc3339(),
        status: JobStatus::Queued,
    };

    manager.queue.enqueue(job)?;
    drop(calibration_payload);
    if start_next_ai_tracking_job(window.app_handle().clone())
        .await?
        .is_none()
    {
        let _ = manager.queue.cancel(&job_id);
        return Err(AppError::SidecarBackpressure(
            "AI tracking is already running; try again after the active job finishes".into(),
        ));
    }

    Ok(job_id)
}

async fn start_next_ai_tracking_job(app: AppHandle) -> AppResult<Option<String>> {
    let manager = app.state::<SidecarManager>();
    let sqlite = app.state::<SqliteDb>();
    let Some(active) = manager.queue.start_next_if_idle()? else {
        return Ok(None);
    };

    let active_job_id = active.job_id.clone();
    let calibration_payload = match load_calibration_payload(&sqlite, &active.calibration_id) {
        Ok(payload) => payload,
        Err(err) => {
            let _ = manager.queue.complete_active(&active_job_id);
            emit_ai_tracking_error(&app, Some(&active_job_id), err.to_string(), false);
            return Err(err);
        }
    };

    // NB: clearing of prior `ai-*` rows is deferred to the per-job consumer
    // — see `consume_job_events` — so that a sidecar that crashes during
    // warm-up (model load, calibration parse, supervision import) doesn't
    // wipe the existing dataset before producing any replacement rows. The
    // clear happens lazily on the first FrameBatch we successfully receive.

    // Subscribe BEFORE sending start_job so we don't miss the first
    // FrameBatch if the sidecar replies fast (small clip + warm cache).
    let events = manager.subscribe();

    if let Err(err) = manager.start(&app).await {
        let _ = manager.queue.complete_active(&active_job_id);
        emit_ai_tracking_error(&app, Some(&active_job_id), err.to_string(), false);
        return Err(err);
    }

    if let Err(err) = manager
        .send(SidecarMessage::StartJob {
            job_id: active.job_id.clone(),
            video_path: active.video_path.clone(),
            calibration: Box::new(calibration_payload),
            frame_skip: active.frame_skip.max(1),
        })
        .await
    {
        let _ = manager.queue.complete_active(&active_job_id);
        emit_ai_tracking_error(&app, Some(&active_job_id), err.to_string(), false);
        return Err(err);
    }

    let project_id = active.project_id.clone();
    let video_id = active.video_id.clone();
    tauri::async_runtime::spawn(consume_job_events(
        app,
        events,
        active.job_id.clone(),
        project_id,
        video_id,
    ));

    Ok(Some(active_job_id))
}

/// Per-job consumer: filters broadcast messages by `job_id`, persists rows
/// to DuckDB, and emits frontend events. Exits on JobComplete or Error so
/// the spawned task doesn't leak across jobs.
async fn consume_job_events(
    app: AppHandle,
    mut events: tokio::sync::broadcast::Receiver<SidecarMessage>,
    job_id: String,
    project_id: String,
    video_id: String,
) {
    // Lazy-clear flag: we wipe prior `ai-*` rows for this project only
    // when the sidecar actually produces a first FrameBatch. A sidecar
    // that crashes during warm-up (or gets force_stop'd on window-close)
    // therefore leaves the existing dataset intact instead of leaving an
    // empty table behind.
    let mut needs_clear = true;
    loop {
        let msg = match events.recv().await {
            Ok(msg) => msg,
            Err(tokio::sync::broadcast::error::RecvError::Lagged(n)) => {
                log::warn!("AI tracking consumer lagged by {n} messages — sidecar is producing faster than DB writes");
                continue;
            }
            Err(tokio::sync::broadcast::error::RecvError::Closed) => {
                log::warn!("AI tracking consumer: broadcast closed");
                break;
            }
        };

        match msg {
            SidecarMessage::FrameBatch {
                job_id: mid,
                frames,
            } if mid == job_id => {
                if needs_clear {
                    if let Some(duckdb) = app.try_state::<DuckDb>() {
                        match duckdb.clear_ai_tracking_rows_for_video(&project_id, &video_id) {
                            Ok(n) if n > 0 => log::info!(
                                "AI tracking: cleared {n} stale ai-* rows for project {project_id} video {video_id} before persisting first batch of job {job_id}"
                            ),
                            Ok(_) => {}
                            Err(e) => log::warn!("AI tracking: failed to clear stale rows: {e}"),
                        }
                    }
                    needs_clear = false;
                }
                if let Err(err) = persist_frame_batch(&app, &project_id, &video_id, &frames) {
                    log::error!("AI tracking: failed to persist frame batch: {err}");
                    emit_ai_tracking_error(&app, Some(&job_id), err.to_string(), false);
                }
                for frame in &frames {
                    let _ = app.emit("tracking-frame", frame);
                }
            }
            SidecarMessage::SmoothedTrackBatch {
                job_id: mid,
                tracks,
            } if mid == job_id => {
                if let Some(duckdb) = app.try_state::<DuckDb>() {
                    match duckdb.apply_smoothed_tracks(&project_id, &video_id, &tracks) {
                        Ok(updated) => {
                            log::info!("AI tracking: smoothed {} rows for job {}", updated, job_id)
                        }
                        Err(err) => {
                            log::error!("AI tracking: smoother UPDATE failed: {err}");
                            emit_ai_tracking_error(&app, Some(&job_id), err.to_string(), true);
                        }
                    }
                }
            }
            SidecarMessage::Checkpoint {
                job_id: mid,
                last_frame,
            } if mid == job_id => {
                if let Some(duckdb) = app.try_state::<DuckDb>() {
                    let _ = duckdb.update_ai_tracking_checkpoint(
                        &project_id,
                        &video_id,
                        &job_id,
                        last_frame as i64,
                        0, // Sprint 4: store last_timestamp_ms once the protocol carries it
                    );
                }
            }
            SidecarMessage::Progress {
                job_id: mid,
                current_frame,
                total_frames,
            } if mid == job_id => {
                let _ = app.emit(
                    "ai-tracking-progress",
                    serde_json::json!({
                        "jobId": &job_id,
                        "currentFrame": current_frame,
                        "totalFrames": total_frames,
                    }),
                );
            }
            SidecarMessage::JobComplete {
                job_id: mid,
                total_frames,
            } if mid == job_id => {
                if let Some(manager) = app.try_state::<SidecarManager>() {
                    let _ = manager.queue.complete_active(&job_id);
                }
                let _ = app.emit(
                    "ai-tracking-complete",
                    serde_json::json!({
                        "jobId": &job_id,
                        "totalFrames": total_frames,
                    }),
                );
                break;
            }
            SidecarMessage::Error {
                job_id: mid,
                message,
                recoverable,
            } => {
                let matches_us = mid.as_deref() == Some(job_id.as_str());
                if matches_us || mid.is_none() {
                    emit_ai_tracking_error(&app, Some(&job_id), message, recoverable);
                    if !recoverable {
                        if let Some(manager) = app.try_state::<SidecarManager>() {
                            let _ = manager.queue.complete_active(&job_id);
                        }
                        break;
                    }
                }
            }
            SidecarMessage::BackendBenchmark { provider, fps } => {
                // Broadcast — not job-scoped. Emits once per sidecar warm-up
                // so the BackendBadge / RightPanel can show CoreML/CPU.
                let _ = app.emit(
                    "ai-tracking-backend",
                    serde_json::json!({ "provider": provider, "fps": fps }),
                );
            }
            _ => {}
        }
    }
}

fn emit_ai_tracking_error(
    app: &AppHandle,
    job_id: Option<&str>,
    message: impl Into<String>,
    recoverable: bool,
) {
    let _ = app.emit(
        "ai-tracking-error",
        serde_json::json!({
            "jobId": job_id,
            "message": message.into(),
            "recoverable": recoverable,
        }),
    );
}

fn persist_frame_batch(
    app: &AppHandle,
    project_id: &str,
    video_id: &str,
    frames: &[TrackedFrame],
) -> AppResult<()> {
    let Some(duckdb) = app.try_state::<DuckDb>() else {
        return Err(AppError::Database(
            "DuckDB state unavailable when persisting AI tracking frames".into(),
        ));
    };
    let ai_frames: Vec<AiTrackedFrame> = frames.iter().map(AiTrackedFrame::from).collect();
    duckdb.insert_ai_frames(project_id, video_id, &ai_frames)
}

#[tauri::command]
#[specta]
pub async fn cancel_ai_tracking(
    manager: State<'_, SidecarManager>,
    job_id: String,
) -> AppResult<()> {
    let status = manager.queue.cancel(&job_id)?;
    if status.is_none() {
        // Cancel is idempotent: a job that already completed (or was never
        // queued) is no longer cancellable, which is the desired end state —
        // not an error. Returning NotFound here surfaced a scary red "AI
        // tracking failed" toast on a benign cancel/finish race. Log + no-op.
        log::debug!("cancel_ai_tracking: job {job_id} not in queue (already finished?); no-op");
        return Ok(());
    }
    let _ = manager
        .send(SidecarMessage::Cancel {
            job_id: job_id.clone(),
        })
        .await;
    if matches!(status, Some(JobStatus::Cancelled)) {
        // Queue slot is now free. New requests start explicitly through
        // start_ai_tracking; busy requests are not left pending.
    }
    Ok(())
}

#[tauri::command]
#[specta]
pub fn list_ai_tracking_queue(manager: State<'_, SidecarManager>) -> AppResult<Vec<QueuedJob>> {
    manager.queue.list()
}

/// Cheap existence check used by the auto-tracking pipeline to decide
/// whether the user's video-switch should trigger a fresh sidecar run or
/// just surface the previously persisted tracks. Returns true if any
/// `ai-raw` or `ai` row exists for (project_id, video_id).
#[tauri::command]
#[specta]
pub fn has_ai_tracking_for_video(
    duckdb: State<'_, DuckDb>,
    project_id: String,
    video_id: String,
) -> AppResult<bool> {
    duckdb.has_ai_tracking_for_video(&project_id, &video_id)
}

#[tauri::command]
#[specta]
pub fn load_ai_detection_frames_for_video(
    duckdb: State<'_, DuckDb>,
    project_id: String,
    video_id: String,
) -> AppResult<Vec<TrackedFrame>> {
    duckdb.get_ai_detection_frames_for_video(&project_id, &video_id)
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SceneCutScan {
    /// Cut timestamps in seconds, ordered ascending.
    pub cuts: Vec<f64>,
}

#[tauri::command]
#[specta]
pub async fn detect_scene_cuts(
    window: Window,
    manager: State<'_, SidecarManager>,
    video_path: String,
    threshold: Option<f32>,
) -> AppResult<SceneCutScan> {
    let video_path = validate_path(&video_path)?;
    // Subscribe BEFORE sending so we don't miss a fast reply on small clips.
    let mut events = manager.subscribe();
    manager.start(window.app_handle()).await?;

    let request_id = Uuid::new_v4().to_string();
    manager
        .send(SidecarMessage::DetectSceneCuts {
            request_id: request_id.clone(),
            video_path: video_path.to_string_lossy().to_string(),
            threshold: threshold.unwrap_or(0.4),
        })
        .await?;

    let result = timeout(SCENE_CUT_TIMEOUT, async {
        loop {
            match events.recv().await {
                Ok(SidecarMessage::SceneCutResult {
                    request_id: rid,
                    cuts,
                }) if rid == request_id => {
                    return Ok::<Vec<f64>, AppError>(cuts);
                }
                Ok(SidecarMessage::Error { message, .. }) => {
                    return Err(AppError::Sidecar(message));
                }
                Ok(_) => continue,
                Err(e) => return Err(AppError::SidecarProtocol(format!("{e}"))),
            }
        }
    })
    .await
    .map_err(|_| AppError::Sidecar("scene cut detection timed out".into()))??;

    Ok(SceneCutScan { cuts: result })
}

/// Read a saved calibration row by id and pack it into the wire payload the
/// Python sidecar expects. Sprint 2 stores everything as JSON strings; here
/// we deserialize and shape into the typed struct so the protocol layer is
/// strongly typed end-to-end.
fn load_calibration_payload(
    sqlite: &SqliteDb,
    calibration_id: &str,
) -> AppResult<CalibrationPayload> {
    sqlite.with_conn(|conn| {
        let row = conn
            .query_row(
                "SELECT id, points_pixel_json, homography_json,
                        inverse_homography_json, field_corners_json,
                        project_id, video_id
                 FROM video_calibrations WHERE id = ?1",
                params![calibration_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, String>(6)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| AppError::Database(e.to_string()))?
            .ok_or_else(|| {
                AppError::NotFound(format!("Calibration not found: {calibration_id}"))
            })?;

        let points_pixel: [[f64; 2]; 4] = serde_json::from_str(&row.1)?;
        let homography: [f64; 9] = serde_json::from_str(&row.2)?;
        let inverse_homography: [f64; 9] = serde_json::from_str(&row.3)?;
        let field_corners: [[f64; 2]; 4] = serde_json::from_str(&row.4)?;

        // Every keyframe for this clip (moving-camera interpolation). Each row's
        // `points_pixel_json` already holds the four pitch-corner pixels at its
        // time — exactly what the sidecar lerps between per frame.
        let mut stmt = conn.prepare(
            "SELECT time_ms, points_pixel_json FROM video_calibrations
             WHERE project_id = ?1 AND video_id = ?2 ORDER BY time_ms ASC",
        )?;
        let keyframes = stmt
            .query_map(params![row.5, row.6], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
            })?
            .map(|res| {
                let (time_ms, pts_json) = res.map_err(|e| AppError::Database(e.to_string()))?;
                let points_pixel: [[f64; 2]; 4] = serde_json::from_str(&pts_json)?;
                Ok(CalibrationKeyframePayload {
                    time_ms,
                    points_pixel,
                })
            })
            .collect::<AppResult<Vec<_>>>()?;

        Ok(CalibrationPayload {
            calibration_id: row.0,
            points_pixel,
            homography,
            inverse_homography,
            field_corners,
            keyframes,
        })
    })
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AiTrackingResumeInfo {
    /// Last checkpoint for the (project, video) pair if a previous run
    /// recorded one. `None` = no checkpoint yet.
    pub checkpoint: Option<AiTrackingCheckpoint>,
    /// Count of `source='ai-raw'` rows currently in tracking_frames for
    /// this project. > 0 means a job crashed before the smoother could
    /// rewrite them — UI can show "Re-smooth" instead of "Run tracking".
    pub raw_row_count: i64,
    /// Count of fully smoothed `source='ai'` rows — a positive number
    /// means an earlier run finished successfully.
    pub smoothed_row_count: i64,
}

#[tauri::command]
#[specta]
pub fn get_ai_tracking_resume_info(
    duckdb: State<'_, DuckDb>,
    project_id: String,
    video_id: String,
) -> AppResult<AiTrackingResumeInfo> {
    let checkpoint = duckdb.ai_tracking_checkpoint(&project_id, &video_id)?;
    let raw_row_count = duckdb.count_ai_tracking_rows(&project_id, &video_id, "ai-raw")?;
    let smoothed_row_count = duckdb.count_ai_tracking_rows(&project_id, &video_id, "ai")?;
    Ok(AiTrackingResumeInfo {
        checkpoint,
        raw_row_count,
        smoothed_row_count,
    })
}
