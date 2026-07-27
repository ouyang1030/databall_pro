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
use std::time::{Duration, SystemTime};
use tauri::Manager;

const MAX_PITCH_ANIMATION_FRAMES: u32 = 3_600;
/// Age at which an abandoned frame directory is swept at startup. A single
/// export can take minutes, so this has to stay comfortably longer than any
/// live export could run; the only directories it can reach belong to a
/// previous process.
const STALE_PITCH_ANIMATION_AGE: Duration = Duration::from_secs(6 * 60 * 60);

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

/// Delete frame directories left behind by a previous run.
///
/// The happy path cleans up after itself, but a crash or a force-quit during an
/// export strands a directory holding up to `MAX_PITCH_ANIMATION_FRAMES` PNGs,
/// and nothing else would ever reclaim it. Errors are logged rather than
/// propagated: a sweep that cannot run is not a reason to fail startup.
fn sweep_stale_pitch_animation_dirs(root: &Path, now: SystemTime) {
    let entries = match std::fs::read_dir(root) {
        Ok(entries) => entries,
        // A root that was never created means there is nothing to sweep.
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
        Err(error) => {
            log::warn!(
                "Could not read pitch animation root {}: {error}",
                root.display()
            );
            return;
        }
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let age = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| now.duration_since(modified).ok());
        // A directory whose age cannot be read is left alone rather than
        // guessed at; the next sweep with a readable mtime will catch it.
        if age.is_none_or(|age| age < STALE_PITCH_ANIMATION_AGE) {
            continue;
        }
        match std::fs::remove_dir_all(&path) {
            Ok(()) => log::info!("Removed stale pitch animation frames: {}", path.display()),
            Err(error) => log::warn!(
                "Could not remove stale pitch animation frames {}: {error}",
                path.display()
            ),
        }
    }
}

/// Sweep abandoned frame directories on a background thread at startup.
pub fn cleanup_stale_pitch_animation_frames(app: &tauri::AppHandle) {
    let Ok(root) = app_pitch_animation_root(app) else {
        return;
    };
    std::thread::spawn(move || sweep_stale_pitch_animation_dirs(&root, SystemTime::now()));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_sweep_removes_only_directories_older_than_the_stale_age() {
        let root = tempfile::tempdir().expect("failed to create temp dir");
        let fresh = root.path().join("fresh");
        let stale = root.path().join("stale");
        std::fs::create_dir_all(&fresh).unwrap();
        std::fs::create_dir_all(&stale).unwrap();
        std::fs::write(stale.join("frame_00000.png"), b"x").unwrap();

        // Move the clock forward instead of back-dating the directories, so the
        // test does not depend on being able to set an mtime.
        let now = SystemTime::now() + STALE_PITCH_ANIMATION_AGE + Duration::from_secs(1);
        // Recreate `fresh` at the shifted "now" so only `stale` is old enough.
        std::fs::remove_dir_all(&fresh).unwrap();
        sweep_stale_pitch_animation_dirs(root.path(), now);

        assert!(!stale.exists(), "a directory past the age limit must go");

        std::fs::create_dir_all(&fresh).unwrap();
        sweep_stale_pitch_animation_dirs(root.path(), SystemTime::now());
        assert!(fresh.exists(), "a directory within the age limit must stay");
    }

    #[test]
    fn sweeping_a_root_that_was_never_created_is_not_an_error() {
        let root = tempfile::tempdir().expect("failed to create temp dir");
        sweep_stale_pitch_animation_dirs(&root.path().join("missing"), SystemTime::now());
    }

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
