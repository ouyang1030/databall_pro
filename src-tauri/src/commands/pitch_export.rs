//! Pitch animation export.
//!
//! The frontend renders a bounded PNG sequence under the app-data directory.
//! This command turns that sequence into a standards-compatible H.264 MP4 with
//! the same FFmpeg discovery path used by the rest of the video subsystem.

use crate::commands::ffmpeg_encoder::{
    attempt_output_path, offline_encoder_candidates, EncoderCandidate, OfflineEncodeJob,
    MARK_AS_BT709,
};
use crate::commands::video::get_ffmpeg_path;
use crate::error::{AppError, AppResult};
use crate::utils::path::{validate_parent_path, validate_path};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, SystemTime};
use tauri::Manager;

const MAX_PITCH_ANIMATION_FRAMES: u32 = 3_600;

/// The bounds the frontend has to respect *before* it starts rendering.
///
/// Rendering a pitch animation writes one PNG per frame to app data, which for
/// a long clip takes minutes. The encoder used to be the only thing that knew
/// about the cap, so an over-long export did all of that work and was then
/// rejected — with the reason buried in a log line. Handing the limits out lets
/// the caller refuse up front, in its own language.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PitchAnimationLimits {
    pub max_frames: u32,
    pub min_fps: f64,
    pub max_fps: f64,
}

#[tauri::command]
#[specta::specta]
pub fn pitch_animation_limits() -> PitchAnimationLimits {
    PitchAnimationLimits {
        max_frames: MAX_PITCH_ANIMATION_FRAMES,
        min_fps: MIN_PITCH_ANIMATION_FPS,
        max_fps: MAX_PITCH_ANIMATION_FPS,
    }
}

const MIN_PITCH_ANIMATION_FPS: f64 = 1.0;
const MAX_PITCH_ANIMATION_FPS: f64 = 60.0;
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
    candidate: &EncoderCandidate,
) -> Vec<String> {
    let mut args = vec![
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
        "-vf".into(),
        format!("scale=out_color_matrix=bt709:out_range=tv,{MARK_AS_BT709}"),
    ];
    args.extend(candidate.args.iter().cloned());
    args.extend([
        "-pix_fmt".into(),
        "yuv420p".into(),
        "-movflags".into(),
        "+faststart".into(),
        output_path.to_string_lossy().to_string(),
    ]);
    args
}

fn encode_pitch_animation_with_candidates(
    ffmpeg: &Path,
    frame_pattern: &Path,
    output_path: &Path,
    fps: f64,
    frame_count: u32,
    candidates: &[EncoderCandidate],
) -> AppResult<String> {
    let mut failures = Vec::new();
    for candidate in candidates {
        let attempt = attempt_output_path(output_path, candidate);
        let args = build_pitch_animation_args(frame_pattern, &attempt, fps, frame_count, candidate);
        let result = crate::utils::process::tied_command(ffmpeg)
            .args(&args)
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output();
        match result {
            Ok(output)
                if output.status.success()
                    && std::fs::metadata(&attempt).is_ok_and(|metadata| metadata.len() > 0) =>
            {
                crate::utils::fs::replace(&attempt, output_path)?;
                return Ok(candidate.name().to_string());
            }
            Ok(output) => {
                let stderr = String::from_utf8_lossy(&output.stderr);
                // FFmpeg names the cause first, then what came of it.
                let cause = stderr.lines().next().unwrap_or("Unknown FFmpeg error");
                log::warn!(
                    "Pitch animation encoder {} failed; trying next candidate: {stderr}",
                    candidate.name()
                );
                failures.push(format!("{}: {cause}", candidate.name()));
            }
            Err(error) => failures.push(format!("{}: {error}", candidate.name())),
        }
        if let Err(error) = std::fs::remove_file(&attempt) {
            if error.kind() != std::io::ErrorKind::NotFound {
                log::warn!(
                    "Could not remove failed Pitch animation attempt {}: {error}",
                    attempt.display()
                );
            }
        }
    }
    Err(AppError::Internal(format!(
        "All FFmpeg Pitch animation encoders failed: {}",
        failures.join("; ")
    )))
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
    if !fps.is_finite() || !(MIN_PITCH_ANIMATION_FPS..=MAX_PITCH_ANIMATION_FPS).contains(&fps) {
        return Err(AppError::Validation(format!(
            "Pitch animation FPS must be between {MIN_PITCH_ANIMATION_FPS} and {MAX_PITCH_ANIMATION_FPS}, got {fps}"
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
    let candidates = offline_encoder_candidates(OfflineEncodeJob::PitchAnimation)?;
    let output_for_task = output_path.clone();

    let selected_encoder = tauri::async_runtime::spawn_blocking(move || -> AppResult<String> {
        encode_pitch_animation_with_candidates(
            &ffmpeg,
            &frame_pattern,
            &output_for_task,
            fps,
            frame_count,
            &candidates,
        )
    })
    .await
    .map_err(|e| AppError::Internal(format!("Pitch animation encoder task failed: {e}")))??;

    log::info!(
        "Pitch animation export complete with {selected_encoder}: {} frames at {fps:.3} FPS -> {}",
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

    fn candidate(
        kind: crate::commands::ffmpeg_encoder::EncoderKind,
        args: &[&str],
    ) -> EncoderCandidate {
        EncoderCandidate {
            kind,
            args: args.iter().map(|value| (*value).to_string()).collect(),
        }
    }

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
            &EncoderCandidate {
                kind: crate::commands::ffmpeg_encoder::EncoderKind::X264,
                args: ["-c:v", "libx264", "-preset", "medium", "-crf", "18"]
                    .into_iter()
                    .map(str::to_string)
                    .collect(),
            },
        );
        assert!(args.windows(2).any(|pair| pair == ["-framerate", "20.000"]));
        assert!(args.windows(2).any(|pair| pair == ["-frames:v", "120"]));
        assert!(args.windows(2).any(|pair| pair == ["-c:v", "libx264"]));
        assert!(args.windows(2).any(|pair| pair == ["-pix_fmt", "yuv420p"]));
        assert_eq!(args.last().map(String::as_str), Some("/tmp/pitch.mp4"));
    }

    #[test]
    fn every_encoder_of_this_computer_keeps_the_pictures_and_their_colours() {
        let Ok(ffmpeg) = get_ffmpeg_path() else {
            return;
        };
        let directory = tempfile::tempdir().unwrap();
        let run = |args: &str| {
            let output = crate::utils::process::tied_command(&ffmpeg)
                .args(["-v", "error", "-y"])
                .args(args.split_whitespace())
                .current_dir(directory.path())
                .output()
                .unwrap();
            assert!(output.status.success(), "{args}: {output:?}");
            output.stdout
        };
        // Grass, and a marker that moves one column of 128 pixels per picture.
        run("-f lavfi -i color=0x3A7D34:s=1280x720:r=20:d=0.5
             -vf format=rgb24,geq=r='if(eq(floor(X/128),N),250,58)':g='if(eq(floor(X/128),N),204,125)':b='if(eq(floor(X/128),N),21,52)'
             -start_number 0 frame_%05d.png");

        let output = directory.path().join("pitch.mp4");
        for candidate in offline_encoder_candidates(OfflineEncodeJob::PitchAnimation).unwrap() {
            let name = candidate.name();
            let encoded = encode_pitch_animation_with_candidates(
                &ffmpeg,
                &directory.path().join("frame_%05d.png"),
                &output,
                20.0,
                10,
                &[candidate],
            );
            if let Err(error) = encoded {
                println!("{name} cannot be used on this computer: {error}");
                assert_ne!(name, "libx264");
                continue;
            }
            let video = run(
                "-i pitch.mp4 -vf fps=20,scale=in_color_matrix=bt709 -f rawvideo -pix_fmt rgb24 -",
            );
            let pictures: Vec<_> = video.chunks_exact(1280 * 720 * 3).collect();
            assert_eq!(pictures.len(), 10, "{name}");
            for (n, picture) in pictures.iter().enumerate() {
                for column in 0..10 {
                    let at = (360 * 1280 + column * 128 + 64) * 3;
                    let drawn = if column == n {
                        [250, 204, 21]
                    } else {
                        [58, 125, 52]
                    };
                    let shown = &picture[at..at + 3];
                    assert!(
                        shown.iter().zip(drawn).all(|(a, b)| a.abs_diff(b) <= 4),
                        "{name}, picture {n}, column {column}: {shown:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn pitch_animation_retries_from_persisted_frames_and_preserves_destination() {
        let Ok(ffmpeg) = get_ffmpeg_path() else {
            return;
        };
        let directory = tempfile::tempdir().unwrap();
        let pattern = directory.path().join("frame_%05d.png");
        let generated = std::process::Command::new(&ffmpeg)
            .args([
                "-y",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=64x64:rate=5:duration=0.6",
                "-frames:v",
                "3",
                "-threads",
                "1",
            ])
            .arg(&pattern)
            .status()
            .unwrap();
        assert!(generated.success());

        let output = directory.path().join("pitch.mp4");
        std::fs::write(&output, b"existing destination").unwrap();
        let invalid = candidate(
            crate::commands::ffmpeg_encoder::EncoderKind::Nvenc,
            &["-c:v", "databallpro_missing_encoder"],
        );
        assert!(encode_pitch_animation_with_candidates(
            &ffmpeg,
            &pattern,
            &output,
            5.0,
            3,
            std::slice::from_ref(&invalid),
        )
        .is_err());
        assert_eq!(std::fs::read(&output).unwrap(), b"existing destination");

        let x264 = candidate(
            crate::commands::ffmpeg_encoder::EncoderKind::X264,
            &["-c:v", "libx264", "-preset", "medium", "-crf", "18"],
        );
        let selected = encode_pitch_animation_with_candidates(
            &ffmpeg,
            &pattern,
            &output,
            5.0,
            3,
            &[invalid, x264],
        )
        .unwrap();
        assert_eq!(selected, "libx264");
        assert!(std::fs::metadata(&output).unwrap().len() > 20);
    }
}
