//! Pitch animation export.
//!
//! The frontend renders a bounded PNG sequence under the app-data directory.
//! This command turns that sequence into a standards-compatible H.264 MP4 with
//! the same FFmpeg discovery path used by the rest of the video subsystem.

use crate::commands::video::get_ffmpeg_path;
use crate::error::{AppError, AppResult};
use crate::utils::path::{validate_parent_path, validate_path};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::Manager;

const MAX_PITCH_ANIMATION_FRAMES: u32 = 3_600;

fn app_pitch_animation_root(app: &tauri::AppHandle) -> AppResult<PathBuf> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::Internal(format!("Failed to resolve app data directory: {e}")))?;
    Ok(app_data.join("pitch-animation"))
}

fn validate_pitch_animation_dir(app: &tauri::AppHandle, frame_dir: &str) -> AppResult<PathBuf> {
    let root = app_pitch_animation_root(app)?;
    std::fs::create_dir_all(&root).map_err(AppError::from)?;
    let root_canonical = root.canonicalize().map_err(|e| {
        AppError::Validation(format!(
            "Pitch animation root does not exist or cannot be resolved: {e}"
        ))
    })?;
    let frame_dir_canonical = validate_path(frame_dir)?;

    if frame_dir_canonical == root_canonical || !frame_dir_canonical.starts_with(&root_canonical) {
        return Err(AppError::Validation(format!(
            "Pitch animation frames must be inside {}",
            root_canonical.display()
        )));
    }
    if !frame_dir_canonical.is_dir() {
        return Err(AppError::NotFound(format!(
            "Pitch animation frame directory not found: {}",
            frame_dir_canonical.display()
        )));
    }

    Ok(frame_dir_canonical)
}

fn build_pitch_animation_args(
    frame_pattern: &Path,
    output_path: &Path,
    fps: f64,
    frame_count: u32,
) -> Vec<String> {
    vec![
        "-y".into(),
        "-nostats".into(),
        "-loglevel".into(),
        "error".into(),
        "-framerate".into(),
        format!("{fps:.3}"),
        "-start_number".into(),
        "0".into(),
        "-i".into(),
        frame_pattern.to_string_lossy().to_string(),
        "-frames:v".into(),
        frame_count.to_string(),
        "-an".into(),
        "-c:v".into(),
        "libx264".into(),
        "-preset".into(),
        "medium".into(),
        "-crf".into(),
        "18".into(),
        "-pix_fmt".into(),
        "yuv420p".into(),
        "-movflags".into(),
        "+faststart".into(),
        output_path.to_string_lossy().to_string(),
    ]
}

/// Encode a numbered `frame_%05d.png` sequence as H.264 MP4.
#[tauri::command]
#[specta::specta]
pub async fn export_pitch_animation(
    app: tauri::AppHandle,
    frame_dir: String,
    output_path: String,
    fps: f64,
    frame_count: u32,
) -> AppResult<String> {
    if !fps.is_finite() || !(1.0..=60.0).contains(&fps) {
        return Err(AppError::Validation(format!(
            "Pitch animation FPS must be between 1 and 60, got {fps}"
        )));
    }
    if frame_count == 0 || frame_count > MAX_PITCH_ANIMATION_FRAMES {
        return Err(AppError::Validation(format!(
            "Pitch animation frame count must be between 1 and {MAX_PITCH_ANIMATION_FRAMES}"
        )));
    }
    if !output_path.to_ascii_lowercase().ends_with(".mp4") {
        return Err(AppError::InvalidFormat(
            "Pitch animation output must use the .mp4 extension".into(),
        ));
    }

    let frame_dir = validate_pitch_animation_dir(&app, &frame_dir)?;
    let first_frame = frame_dir.join("frame_00000.png");
    let last_frame = frame_dir.join(format!("frame_{:05}.png", frame_count - 1));
    if !first_frame.is_file() || !last_frame.is_file() {
        return Err(AppError::NotFound(
            "Pitch animation frame sequence is incomplete".into(),
        ));
    }

    let output_path = validate_parent_path(&output_path)?;
    let frame_pattern = frame_dir.join("frame_%05d.png");
    let ffmpeg = get_ffmpeg_path()?;
    let args = build_pitch_animation_args(&frame_pattern, &output_path, fps, frame_count);
    let output_for_error = output_path.clone();

    let output = tauri::async_runtime::spawn_blocking(move || {
        Command::new(&ffmpeg)
            .args(&args)
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
    })
    .await
    .map_err(|e| AppError::Internal(format!("Pitch animation encoder task failed: {e}")))?
    .map_err(|e| AppError::Internal(format!("Failed to execute FFmpeg: {e}")))?;

    if !output.status.success() {
        let _ = std::fs::remove_file(&output_for_error);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let last = stderr.lines().last().unwrap_or("Unknown FFmpeg error");
        log::error!("Pitch animation export failed: {stderr}");
        return Err(AppError::Internal(format!(
            "Pitch animation export failed: {last}"
        )));
    }

    log::info!(
        "Pitch animation export complete: {} frames at {fps:.3} FPS -> {}",
        frame_count,
        output_path.display()
    );
    Ok(output_path.to_string_lossy().to_string())
}

/// Remove a frontend-generated pitch animation frame sequence.
#[tauri::command]
#[specta::specta]
pub async fn cleanup_pitch_animation_frames(
    app: tauri::AppHandle,
    frame_dir: String,
) -> AppResult<()> {
    let frame_dir = validate_pitch_animation_dir(&app, &frame_dir)?;
    tauri::async_runtime::spawn_blocking(move || std::fs::remove_dir_all(frame_dir))
        .await
        .map_err(|e| AppError::Internal(format!("Pitch animation cleanup task failed: {e}")))?
        .map_err(AppError::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ffmpeg_args_encode_exact_mp4_frame_count() {
        let args = build_pitch_animation_args(
            Path::new("/tmp/frames/frame_%05d.png"),
            Path::new("/tmp/pitch.mp4"),
            20.0,
            120,
        );
        assert!(args.windows(2).any(|pair| pair == ["-framerate", "20.000"]));
        assert!(args.windows(2).any(|pair| pair == ["-frames:v", "120"]));
        assert!(args.windows(2).any(|pair| pair == ["-c:v", "libx264"]));
        assert!(args.windows(2).any(|pair| pair == ["-pix_fmt", "yuv420p"]));
        assert_eq!(args.last().map(String::as_str), Some("/tmp/pitch.mp4"));
    }
}
