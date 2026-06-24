//! Burn-in VFX export (E5).
//!
//! Composites a transparent PNG sequence (rendered in the frontend at the
//! video's native resolution) onto the source video and writes a new file.
//! Audio is stream-copied so the encode passes only re-encode the video
//! track. Front-end is responsible for generating the PNG sequence into
//! `overlay_dir` with filenames `frame_00000.png`, `frame_00001.png`, …

use crate::commands::video::get_ffmpeg_path;
use crate::error::{AppError, AppResult};
use crate::utils::path::{validate_parent_path, validate_path};
use serde::Serialize;
use specta::specta;
use specta::Type;
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::{Emitter, Manager};

#[derive(Debug, Clone, Copy, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum BurnInQualityPreset {
    Fast,
    Balanced,
    HighQuality,
}

impl BurnInQualityPreset {
    fn ffmpeg_args(self) -> (&'static str, &'static str) {
        match self {
            Self::Fast => ("veryfast", "23"),
            Self::Balanced => ("medium", "20"),
            Self::HighQuality => ("slow", "18"),
        }
    }
}

#[derive(Debug, Clone, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BurnInExportRequest {
    input_path: String,
    output_path: String,
    overlay_dir: String,
    fps: f64,
    duration_sec: f64,
    quality: BurnInQualityPreset,
    export_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BurnInProgressPayload {
    export_id: String,
    phase: &'static str,
    progress: f64,
}

fn emit_burn_in_progress(
    app: &tauri::AppHandle,
    export_id: &str,
    phase: &'static str,
    progress: f64,
) {
    let payload = BurnInProgressPayload {
        export_id: export_id.to_string(),
        phase,
        progress: progress.clamp(0.0, 100.0),
    };
    if let Err(e) = app.emit("burn-in-export-progress", payload) {
        log::warn!("Failed to emit burn-in progress event: {e}");
    }
}

fn app_burn_in_root(app: &tauri::AppHandle) -> AppResult<PathBuf> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::Internal(format!("Failed to resolve app data directory: {e}")))?;
    Ok(app_data.join("burn-in"))
}

/// Run the FFmpeg overlay pipeline. Returns the canonicalized output path
/// on success. Blocking — call from an `async` Tauri command which runs on
/// the Tauri runtime thread, so the UI thread isn't pinned during encode.
#[tauri::command]
#[specta]
pub async fn export_burn_in_video(
    app: tauri::AppHandle,
    request: BurnInExportRequest,
) -> AppResult<String> {
    let BurnInExportRequest {
        input_path,
        output_path,
        overlay_dir,
        fps,
        duration_sec,
        quality,
        export_id,
    } = request;

    if !fps.is_finite() || fps <= 0.0 {
        return Err(AppError::Validation(format!(
            "Invalid fps for burn-in export: {fps}"
        )));
    }
    if !duration_sec.is_finite() || duration_sec <= 0.0 {
        return Err(AppError::Validation(format!(
            "Invalid duration for burn-in export: {duration_sec}"
        )));
    }
    if export_id.trim().is_empty() {
        return Err(AppError::Validation(
            "Burn-in export id cannot be empty".into(),
        ));
    }

    let input_canonical = validate_path(&input_path)?;
    let input_path_str = input_canonical.to_string_lossy().to_string();
    if !input_canonical.exists() {
        return Err(AppError::NotFound(format!(
            "Input video not found: {input_path_str}"
        )));
    }

    let overlay_canonical = validate_path(&overlay_dir)?;
    if !overlay_canonical.is_dir() {
        return Err(AppError::NotFound(format!(
            "Overlay directory not found: {}",
            overlay_canonical.display()
        )));
    }
    // FFmpeg image2 demuxer needs a printf-style path; PNG filenames are
    // always five-digit zero-padded.
    let overlay_pattern = overlay_canonical.join("frame_%05d.png");
    let overlay_pattern_str = overlay_pattern.to_string_lossy().to_string();

    let output_canonical = validate_parent_path(&output_path)?;
    let output_path_str = output_canonical.to_string_lossy().to_string();

    let ffmpeg = get_ffmpeg_path()?;
    let (preset, crf) = quality.ffmpeg_args();
    emit_burn_in_progress(&app, &export_id, "ffmpeg", 0.0);

    // -framerate before -i is the input framerate of the PNG sequence and
    //   must match the source video's framerate for accurate sync.
    // overlay=shortest=1 stops the encode when either input ends, so a
    //   trailing-effect-only PNG run doesn't extend the source video.
    // -c:a copy preserves the audio track without re-encoding.
    // -pix_fmt yuv420p ensures broad downstream player compatibility.
    // -progress pipe:1 emits machine-readable key=value progress to stdout.
    // We parse out_time_ms against the known source duration and forward it
    // to the webview so the UI is tied to FFmpeg's actual encode position.
    let mut child = Command::new(&ffmpeg)
        .args([
            "-y",
            "-nostats",
            "-i",
            &input_path_str,
            "-framerate",
            &format!("{fps:.3}"),
            "-start_number",
            "0",
            "-i",
            &overlay_pattern_str,
            "-filter_complex",
            "[0:v][1:v]overlay=shortest=1:format=auto",
            "-c:v",
            "libx264",
            "-preset",
            preset,
            "-crf",
            crf,
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "copy",
            "-map_metadata",
            "0",
            "-progress",
            "pipe:1",
            &output_path_str,
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            log::error!("Failed to spawn ffmpeg for burn-in: {e}");
            AppError::Internal(format!("Failed to execute ffmpeg: {e}"))
        })?;

    let stderr_buf = Arc::new(Mutex::new(Vec::new()));
    let stderr_handle = child.stderr.take().map(|mut stderr| {
        let stderr_buf = Arc::clone(&stderr_buf);
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = stderr.read_to_end(&mut buf);
            if let Ok(mut locked) = stderr_buf.lock() {
                *locked = buf;
            }
        })
    });

    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            let raw_time = line
                .strip_prefix("out_time_ms=")
                .or_else(|| line.strip_prefix("out_time_us="));
            if let Some(raw) = raw_time {
                if let Ok(out_time_us) = raw.parse::<f64>() {
                    let progress = (out_time_us / (duration_sec * 1_000_000.0)) * 100.0;
                    emit_burn_in_progress(&app, &export_id, "ffmpeg", progress);
                }
            }
        }
    }

    let status = child.wait().map_err(|e| {
        log::error!("Failed to wait for ffmpeg burn-in: {e}");
        AppError::Internal(format!("Failed to wait for ffmpeg: {e}"))
    })?;
    if let Some(handle) = stderr_handle {
        let _ = handle.join();
    }

    if !status.success() {
        let stderr = stderr_buf
            .lock()
            .ok()
            .map(|buf| String::from_utf8_lossy(&buf).to_string())
            .unwrap_or_default();
        let last = stderr.lines().last().unwrap_or("Unknown error");
        log::error!("ffmpeg burn-in failed: {stderr}");
        return Err(AppError::Internal(format!("ffmpeg failed: {last}")));
    }

    emit_burn_in_progress(&app, &export_id, "ffmpeg", 100.0);
    log::info!("Burn-in export complete: {input_path_str} + {overlay_dir} -> {output_path_str}");
    Ok(output_path_str)
}

/// Remove a burn-in PNG sequence directory created under app data.
#[tauri::command]
#[specta]
pub async fn cleanup_burn_in_overlay_dir(
    app: tauri::AppHandle,
    overlay_dir: String,
) -> AppResult<()> {
    let overlay_canonical = validate_path(&overlay_dir)?;
    let root = app_burn_in_root(&app)?;
    std::fs::create_dir_all(&root).map_err(AppError::from)?;
    let root_canonical = root.canonicalize().map_err(|e| {
        AppError::Validation(format!(
            "Burn-in root does not exist or cannot be resolved: {e}"
        ))
    })?;

    if !overlay_canonical.starts_with(&root_canonical) {
        return Err(AppError::Validation(format!(
            "Refusing to remove non burn-in directory: {}",
            overlay_canonical.display()
        )));
    }

    if overlay_canonical.is_dir() {
        std::fs::remove_dir_all(&overlay_canonical).map_err(AppError::from)?;
    }
    Ok(())
}
