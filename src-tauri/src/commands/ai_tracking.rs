//! AI tracking commands (native in-process engine).

use crate::commands::blocking;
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
use std::ffi::OsStr;
use tauri::{AppHandle, Emitter, Manager, State, Window};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StartAITrackingRequest {
    pub job_id: String,
    pub project_id: String,
    pub video_id: String,
    pub video_path: String,
    pub calibration_id: String,
    pub frame_skip: u32,
}

/// The frame stride a job will actually run at, honouring `DBP_FRAME_SKIP`.
///
/// The stride is the single biggest inference-side lever on association
/// quality — halving it halves the motion between processed frames, and with it
/// the geometric ambiguity when two players cross — but the *cost* is
/// proportional, so the right value is a measurement rather than an opinion.
/// The caller's value is a compile-time constant on the frontend, which makes a
/// stride A/B a rebuild each way; an override turns it into two runs.
///
/// Applied here, where the queue entry is built, so a single place decides it
/// and the queued job carries the effective value to the pipeline, the logs and
/// the UI.
fn effective_frame_skip(requested: u32) -> u32 {
    resolve_frame_skip(requested, std::env::var_os("DBP_FRAME_SKIP").as_deref())
}

/// [`effective_frame_skip`] with the environment passed in. Ignores `raw` if it
/// is absent or unparseable, and clamps to at least 1 like the caller's value.
///
/// Split from the env read so the rules can be tested without touching the
/// process environment. `setenv` is not safe against a concurrent `getenv`, and
/// this crate's tests run in parallel in one binary alongside code that reads
/// `DBP_TRACK_DEBUG` on every `ByteTracker::new` — so a test that set the
/// variable would be racing that read, not merely being untidy.
fn resolve_frame_skip(requested: u32, raw: Option<&OsStr>) -> u32 {
    let requested = requested.max(1);
    let Some(raw) = raw else {
        return requested;
    };
    match raw.to_str().and_then(|v| v.trim().parse::<u32>().ok()) {
        Some(override_value) if override_value >= 1 => {
            log::info!(
                "AI tracking: DBP_FRAME_SKIP overrides the requested stride \
                 {requested} with {override_value}"
            );
            override_value
        }
        _ => {
            log::warn!(
                "AI tracking: DBP_FRAME_SKIP={raw:?} is not a positive integer — \
                 keeping the requested stride {requested}"
            );
            requested
        }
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
    let job_id = Uuid::parse_str(&request.job_id)
        .map_err(|error| AppError::Validation(format!("Invalid AI tracking job id: {error}")))?
        .to_string();
    let job = QueuedJob {
        job_id: job_id.clone(),
        project_id: request.project_id.clone(),
        video_id: request.video_id.clone(),
        video_path: video_path.to_string_lossy().to_string(),
        calibration_id: request.calibration_id.clone(),
        frame_skip: effective_frame_skip(request.frame_skip),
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
    let project_id = active.project_id.clone();
    let video_id = active.video_id.clone();
    let fail_start = |err: AppError| {
        let _ = manager.queue.complete_active(&active_job_id);
        emit_ai_tracking_error(
            &app,
            &active_job_id,
            &project_id,
            &video_id,
            err.to_string(),
            false,
        );
        err
    };

    let calibration_payload = match load_calibration_payload(&sqlite, &active.calibration_id) {
        Ok(payload) => payload,
        Err(err) => return Err(fail_start(err)),
    };
    let model_path = match super::model_paths::resolve_bundled_model(
        &app,
        super::model_paths::DETECTOR_MODEL_ENV,
        super::model_paths::DETECTOR_MODEL_FILE,
    ) {
        Some(path) => path,
        None => {
            return Err(fail_start(AppError::FileNotFound(
                "AI tracking model (best_stg2.onnx) not found in app resources".into(),
            )))
        }
    };
    let ffmpeg = match super::video::get_ffmpeg_path() {
        Ok(path) => path,
        Err(err) => return Err(fail_start(err)),
    };

    // NB: clearing of prior `ai-*` rows is deferred to the per-job consumer
    // — see `consume_job_events` — so that a job that crashes during warm-up
    // (model load, calibration parse) doesn't wipe the existing dataset before
    // producing any replacement rows. The clear happens lazily on the first
    // FrameBatch we successfully receive.

    // Read the clip's highest existing track id *now*, while its rows are still
    // there — the clear above is deferred to the consumer, so by the time the
    // job produces anything this is gone. Identities continue above it so a
    // re-track cannot hand an old id to a new player, which is what silently
    // re-pointed bound telestration effects at strangers.
    let track_id_base = app
        .try_state::<DuckDb>()
        .map(|duckdb| {
            duckdb
                .highest_ai_track_id(&active.project_id, &active.video_id)
                .unwrap_or_else(|err| {
                    // Not fatal, but say so: falling back to 0 means this run
                    // reuses ids, and any effect bound from an earlier run will
                    // follow the wrong player rather than simply going blank.
                    log::warn!(
                        "AI tracking: could not read the clip's highest track id ({err}); \
                         re-used identities may re-point existing bound effects"
                    );
                    0
                })
        })
        // Same consequence as the error above — ids restart at 1 and an effect
        // bound from an earlier run follows a stranger — so it gets the same
        // warning rather than passing for a clip that has simply never been
        // tracked.
        .unwrap_or_else(|| {
            log::warn!(
                "AI tracking: no database handle when reading the clip's highest \
                 track id; re-used identities may re-point existing bound effects"
            );
            0
        });

    // Subscribe BEFORE spawning the job so we don't miss the first FrameBatch
    // on a fast start (small clip + warm session cache).
    let events = manager.subscribe();

    let request = crate::inference::pipeline::NativeTrackingRequest {
        job_id: active.job_id.clone(),
        video_path: std::path::PathBuf::from(&active.video_path),
        calibration: crate::inference::detector::Calibration::from_payload(&calibration_payload),
        frame_skip: active.frame_skip.max(1),
        track_id_base,
    };
    let cancel_flag = manager.register_native_job(&active.job_id);
    let sender = manager.event_sender();
    let app_for_cleanup = app.clone();
    let job_for_cleanup = active.job_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Stamp the stride and the id base on every run. Two comparison runs
        // are otherwise indistinguishable in the log, and the numbers they
        // produce — abstention rate, ambiguous groups, identity count — are
        // only comparable against a known stride.
        log::info!(
            "AI tracking job {} running on the native engine (frame_skip={}, \
             track ids continue above {})",
            request.job_id,
            request.frame_skip,
            request.track_id_base
        );
        crate::inference::pipeline::run_tracking_job(
            &request,
            &model_path,
            &ffmpeg,
            &cancel_flag,
            &|msg| {
                // A send error just means no live subscribers — the consumer
                // subscribed before spawn, so this only happens at teardown.
                let _ = sender.send(msg);
            },
        );
        if let Some(manager) = app_for_cleanup.try_state::<SidecarManager>() {
            manager.unregister_native_job(&job_for_cleanup);
        }
    });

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
                    emit_ai_tracking_error(
                        &app,
                        &job_id,
                        &project_id,
                        &video_id,
                        err.to_string(),
                        false,
                    );
                }
                for frame in &frames {
                    let _ = app.emit(
                        "tracking-frame",
                        tracking_frame_event(&job_id, &project_id, &video_id, frame),
                    );
                }
            }
            SidecarMessage::SmoothedTrackBatch {
                job_id: mid,
                merges,
                tracks,
            } if mid == job_id => {
                if let Some(duckdb) = app.try_state::<DuckDb>() {
                    match duckdb.apply_smoothed_tracks(&project_id, &video_id, &merges, &tracks) {
                        Ok((re_keyed, dropped, updated, bridged)) => {
                            log::info!(
                                "AI tracking: smoothed {updated} rows for job {job_id} \
                                 ({bridged} interpolated rows bridged gaps where the track \
                                  had no detection; tracklet association merged {} identities, \
                                  {re_keyed} rows re-keyed, {dropped} duplicate rows dropped \
                                  where a merge crossed a double detection)",
                                merges.len()
                            )
                        }
                        Err(err) => {
                            log::error!("AI tracking: smoother UPDATE failed: {err}");
                            emit_ai_tracking_error(
                                &app,
                                &job_id,
                                &project_id,
                                &video_id,
                                err.to_string(),
                                true,
                            );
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
                        "projectId": &project_id,
                        "videoId": &video_id,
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
                        "projectId": &project_id,
                        "videoId": &video_id,
                        "totalFrames": total_frames,
                    }),
                );
                break;
            }
            SidecarMessage::JobCancelled { job_id: mid } if mid == job_id => {
                if let Some(manager) = app.try_state::<SidecarManager>() {
                    let _ = manager.queue.complete_active(&job_id);
                }
                break;
            }
            SidecarMessage::Error {
                job_id: mid,
                message,
                recoverable,
            } => {
                let matches_us = mid.as_deref() == Some(job_id.as_str());
                if matches_us || mid.is_none() {
                    emit_ai_tracking_error(
                        &app,
                        &job_id,
                        &project_id,
                        &video_id,
                        message,
                        recoverable,
                    );
                    // The native runner emits Error only as its terminal
                    // outcome. `recoverable` means the user may retry after
                    // changing calibration/input; it does not mean this job
                    // keeps running.
                    if let Some(manager) = app.try_state::<SidecarManager>() {
                        let _ = manager.queue.complete_active(&job_id);
                    }
                    break;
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
    job_id: &str,
    project_id: &str,
    video_id: &str,
    message: impl Into<String>,
    recoverable: bool,
) {
    let _ = app.emit(
        "ai-tracking-error",
        serde_json::json!({
            "jobId": job_id,
            "projectId": project_id,
            "videoId": video_id,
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

fn tracking_frame_event(
    job_id: &str,
    project_id: &str,
    video_id: &str,
    frame: &TrackedFrame,
) -> serde_json::Value {
    serde_json::json!({
        "jobId": job_id,
        "projectId": project_id,
        "videoId": video_id,
        "frame": frame,
    })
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
    // Signal the native runner to stop between frames.
    manager.cancel_native_job(&job_id);
    // An active slot remains occupied until the runner flushes its final batch
    // and consume_job_events receives JobCancelled. Pending cancellations are
    // removed immediately and have no runner to acknowledge.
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
pub async fn has_ai_tracking_for_video(
    app: AppHandle,
    project_id: String,
    video_id: String,
) -> AppResult<bool> {
    blocking::with(app, move |db: &DuckDb| {
        db.has_ai_tracking_for_video(&project_id, &video_id)
    })
    .await
}

#[tauri::command]
#[specta]
pub async fn load_ai_detection_frames_for_video(
    app: AppHandle,
    project_id: String,
    video_id: String,
) -> AppResult<Vec<TrackedFrame>> {
    blocking::with(app, move |db: &DuckDb| {
        db.get_ai_detection_frames_for_video(&project_id, &video_id)
    })
    .await
}

/// Every AI track id a clip currently has, so the telestration editor can tell
/// a bound effect whose player is merely occluded from one whose identity no
/// longer exists at all.
#[tauri::command]
#[specta]
pub async fn load_ai_track_ids_for_video(
    app: AppHandle,
    project_id: String,
    video_id: String,
) -> AppResult<Vec<u32>> {
    blocking::with(app, move |db: &DuckDb| {
        db.ai_track_ids_for_video(&project_id, &video_id)
    })
    .await
}

const MAX_AI_DETECTION_WINDOW_MS: u64 = 120_000;

#[tauri::command]
#[specta]
pub async fn load_ai_detection_frame_window(
    app: AppHandle,
    project_id: String,
    video_id: String,
    start_ms: u64,
    end_ms: u64,
) -> AppResult<Vec<TrackedFrame>> {
    if end_ms < start_ms || end_ms.saturating_sub(start_ms) > MAX_AI_DETECTION_WINDOW_MS {
        return Err(AppError::Validation(format!(
            "AI detection window must be ordered and no longer than {MAX_AI_DETECTION_WINDOW_MS} ms"
        )));
    }
    let start = i64::try_from(start_ms)
        .map_err(|_| AppError::Validation("AI detection window start is too large".into()))?;
    let end = i64::try_from(end_ms)
        .map_err(|_| AppError::Validation("AI detection window end is too large".into()))?;
    blocking::with(app, move |db: &DuckDb| {
        db.get_ai_detection_frame_window(&project_id, &video_id, start, end)
    })
    .await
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
    _window: Window,
    _manager: State<'_, SidecarManager>,
    video_path: String,
    threshold: Option<f32>,
) -> AppResult<SceneCutScan> {
    let video_path = validate_path(&video_path)?;
    let ffmpeg = super::video::get_ffmpeg_path()?;
    let thr = threshold.unwrap_or(0.4);
    let cuts = tauri::async_runtime::spawn_blocking(move || {
        crate::inference::scene_cut::detect_scene_cuts(&ffmpeg, &video_path, thr)
    })
    .await
    .map_err(|e| AppError::Internal(format!("scene-cut task panicked: {e}")))??;
    Ok(SceneCutScan { cuts })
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

        // Prefer the dense per-frame field track when it exists: the "Auto map"
        // pass writes one row per frame with `source = 'auto_track'`, an
        // accurate per-frame homography. Mixing those with stale sparse manual
        // keyframes would distort the lerp between dense samples, so when any
        // dense row is present we build the keyframes from `auto_track` rows
        // only. Otherwise fall back to every row (manual / sparse keyframes) —
        // exactly what the tracker lerps between per frame.
        let dense_rows: i64 = conn.query_row(
            "SELECT COUNT(*) FROM video_calibrations
             WHERE project_id = ?1 AND video_id = ?2 AND source = 'auto_track'",
            params![row.5, row.6],
            |r| r.get(0),
        )?;
        let keyframe_sql = if dense_rows > 0 {
            "SELECT time_ms, points_pixel_json FROM video_calibrations
             WHERE project_id = ?1 AND video_id = ?2 AND source = 'auto_track'
             ORDER BY time_ms ASC"
        } else {
            "SELECT time_ms, points_pixel_json FROM video_calibrations
             WHERE project_id = ?1 AND video_id = ?2 ORDER BY time_ms ASC"
        };
        let mut stmt = conn.prepare(keyframe_sql)?;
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
pub async fn get_ai_tracking_resume_info(
    app: AppHandle,
    project_id: String,
    video_id: String,
) -> AppResult<AiTrackingResumeInfo> {
    blocking::with(app, move |db: &DuckDb| {
        let checkpoint = db.ai_tracking_checkpoint(&project_id, &video_id)?;
        let raw_row_count = db.count_ai_tracking_rows(&project_id, &video_id, "ai-raw")?;
        let smoothed_row_count = db.count_ai_tracking_rows(&project_id, &video_id, "ai")?;
        Ok(AiTrackingResumeInfo {
            checkpoint,
            raw_row_count,
            smoothed_row_count,
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracking_frame_event_carries_full_job_scope() {
        let frame = TrackedFrame {
            frame_idx: 12,
            ts_ms: 480,
            detections: Vec::new(),
        };
        let event = tracking_frame_event("job-a", "project-a", "clip-a.mp4", &frame);

        assert_eq!(event["jobId"], "job-a");
        assert_eq!(event["projectId"], "project-a");
        assert_eq!(event["videoId"], "clip-a.mp4");
        assert_eq!(event["frame"]["frameIdx"], 12);
        assert_eq!(event["frame"]["tsMs"], 480);
    }

    /// The override's rules, exercised on [`resolve_frame_skip`] rather than by
    /// setting `DBP_FRAME_SKIP` for real. `setenv` races any concurrent
    /// `getenv`, and this binary runs its tests in parallel next to
    /// `ByteTracker::new`, which reads `DBP_TRACK_DEBUG` on construction — so
    /// the process environment is not ours to mutate, whatever we do with the
    /// value afterwards.
    #[test]
    fn frame_skip_override_is_opt_in_and_refuses_nonsense() {
        let skip =
            |requested, raw: Option<&str>| resolve_frame_skip(requested, raw.map(OsStr::new));

        assert_eq!(skip(2, None), 2, "unset must change nothing");
        assert_eq!(skip(0, None), 1, "still clamped to a real stride");

        assert_eq!(skip(2, Some("1")), 1);
        assert_eq!(skip(2, Some(" 4 ")), 4, "surrounding space is tolerated");

        // A typo must not silently produce stride 0 (an infinite loop) or 1 (a
        // 2× slowdown the operator did not ask for) — it keeps the caller's.
        for bad in ["0", "-1", "two", ""] {
            assert_eq!(skip(2, Some(bad)), 2, "DBP_FRAME_SKIP={bad:?}");
        }
    }
}
