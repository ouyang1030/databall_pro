//! Playback proxies for smooth 4K scrubbing.
//!
//! A "proxy" is a lower-resolution (long edge ≤ 1080p), fast-start H.264 copy
//! of a clip, stored under `<projectDir>/proxies/<stem>.proxy.mp4`. The
//! Telestration `<video>` element plays the proxy so 4K decode + canvas
//! compositing stay smooth; effects are authored in normalized [0,1]
//! coordinates and re-rendered at full resolution on export (`burn_in`), so
//! the proxy never touches output quality.
//!
//! Homography-based effects (carpet arrows, distance lines) need the clip's
//! *source* resolution — not the proxy element's — which is why
//! [`get_proxy_status`] returns `source_width` / `source_height` for the
//! frontend to thread into the draw context.

use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde::{Deserialize, Serialize};
use specta::{specta, Type};
use tauri::{Emitter, Window};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

use crate::commands::ffmpeg_encoder::{
    attempt_output_path, offline_encoder_candidates, EncoderCandidate, OfflineEncodeJob,
};
use crate::commands::video::get_ffmpeg_path;
use crate::error::{AppError, AppResult};
use crate::utils::path::validate_path;

/// Long-edge cap for proxies — 1080p is the smoothness/quality sweet spot for
/// scrubbing and matches the detector's processing resolution.
const PROXY_LONG_EDGE: u32 = 1920;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProxyStatus {
    /// The clip's true (source) pixel dimensions — the coordinate space the
    /// calibration homography lives in. Threaded into the overlay draw context
    /// so carpet/distance effects stay correct while a lower-res proxy plays.
    pub source_width: u32,
    pub source_height: u32,
    /// The clip's true duration in milliseconds. A proxy is a re-encode, so its
    /// container duration can differ from the original by a few frames; the
    /// burn-in plan is built against the ORIGINAL, and taking the duration off
    /// the playing (proxy) element made `overlay=shortest=1` clip the tail off
    /// the exported file. `0.0` when the probe reported no duration.
    pub source_duration_ms: f64,
    /// Absolute path to a ready, up-to-date proxy, or `null` if none exists yet.
    pub proxy_path: Option<String>,
    /// True when no fresh proxy exists — the frontend should kick off
    /// [`generate_proxy`] (and meanwhile play the original).
    pub needs_generation: bool,
    /// True when the source is already small enough that a proxy would not
    /// help (long edge ≤ cap) — the frontend just plays the original.
    pub source_is_small: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProxyProgressPayload {
    video_path: String,
    progress: f64,
}

/// `<projectDir>/proxies/<clip-stem>.proxy.mp4`.
///
/// `pub(crate)` because the AI decode path needs the same answer: it opens
/// the proxy instead of the 4K original, and it had its own copy of both this
/// and the freshness rule. A silent disagreement between them is the worst
/// kind — changing the filename or the rule here would just make tracking
/// fall back to full-resolution decode with no error, which reads as the
/// pipeline being slow rather than as a bug.
pub(crate) fn proxy_path_for(project_dir: &Path, video_path: &Path) -> PathBuf {
    let stem = video_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "clip".to_string());
    project_dir
        .join("proxies")
        .join(format!("{stem}.proxy.mp4"))
}

/// A proxy is fresh when it is at least as new as its source (so
/// re-trimming / replacing a clip invalidates a stale proxy by mtime).
pub(crate) fn proxy_is_fresh(proxy: &Path, source: &Path) -> bool {
    let (Ok(pm), Ok(sm)) = (
        std::fs::metadata(proxy).and_then(|m| m.modified()),
        std::fs::metadata(source).and_then(|m| m.modified()),
    ) else {
        return false;
    };
    pm >= sm
}

#[tauri::command]
#[specta]
pub async fn get_proxy_status(project_dir: String, video_path: String) -> AppResult<ProxyStatus> {
    let source = validate_path(&video_path)?;
    let project = validate_path(&project_dir)?;
    let ffmpeg = get_ffmpeg_path()?;

    let probe = crate::inference::video::probe(&ffmpeg, &source)
        .map_err(|e| AppError::InvalidFormat(format!("could not probe {video_path}: {e}")))?;
    let source_is_small = probe.width.max(probe.height) as u32 <= PROXY_LONG_EDGE;

    let proxy = proxy_path_for(&project, &source);
    let fresh = proxy_is_fresh(&proxy, &source);

    Ok(ProxyStatus {
        source_width: probe.width as u32,
        source_height: probe.height as u32,
        source_duration_ms: probe.duration_s * 1000.0,
        proxy_path: fresh.then(|| proxy.to_string_lossy().to_string()),
        // Only worth generating when the source is actually large.
        needs_generation: !fresh && !source_is_small,
        source_is_small,
    })
}

#[tauri::command]
#[specta]
pub async fn generate_proxy(
    window: Window,
    project_dir: String,
    video_path: String,
) -> AppResult<String> {
    let source = validate_path(&video_path)?;
    let project = validate_path(&project_dir)?;
    let ffmpeg = get_ffmpeg_path()?;

    let proxy = proxy_path_for(&project, &source);
    if proxy_is_fresh(&proxy, &source) {
        return Ok(proxy.to_string_lossy().to_string());
    }
    if let Some(parent) = proxy.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| AppError::Io(format!("could not create proxies dir: {e}")))?;
    }
    // Any temp file already sitting there belongs to an encode that is over —
    // this one has not spawned yet, and each attempt uses a fresh name.
    sweep_proxy_temp_files(&project);

    // Probe duration for progress; a failure here just means no progress bar.
    let duration_s = crate::inference::video::probe(&ffmpeg, &source)
        .map(|p| p.duration_s)
        .unwrap_or(0.0);

    // Downscale to fit within the long-edge cap, preserving aspect, only
    // shrinking (`force_original_aspect_ratio=decrease`), even dims
    // (`force_divisible_by=2`).
    let scale = format!(
        "scale={PROXY_LONG_EDGE}:{PROXY_LONG_EDGE}:force_original_aspect_ratio=decrease:force_divisible_by=2"
    );
    let candidates = offline_encoder_candidates(OfflineEncodeJob::Proxy)?;
    let mut reported_progress = 0.0_f64;
    let mut failures = Vec::new();
    for candidate in &candidates {
        let tmp = attempt_output_path(&proxy, candidate);
        match run_proxy_attempt(
            &window,
            &ffmpeg,
            &source,
            &tmp,
            &scale,
            duration_s,
            &video_path,
            candidate,
            &mut reported_progress,
        )
        .await
        {
            Ok(()) => {
                crate::utils::fs::replace(&tmp, &proxy)?;
                let _ = window.emit(
                    "proxy-progress",
                    ProxyProgressPayload {
                        video_path: video_path.clone(),
                        progress: 100.0,
                    },
                );
                log::info!(
                    "Proxy encoded with {}: {}",
                    candidate.name(),
                    proxy.display()
                );
                return Ok(proxy.to_string_lossy().to_string());
            }
            Err(error) => {
                let _ = std::fs::remove_file(&tmp);
                log::warn!(
                    "Proxy encoder {} failed; trying next candidate: {}",
                    candidate.name(),
                    error
                );
                failures.push(format!("{}: {error}", candidate.name()));
            }
        }
    }

    Err(AppError::Internal(format!(
        "all FFmpeg proxy encoders failed: {}",
        failures.join("; ")
    )))
}

/// Delete the partial files an interrupted proxy encode leaves in `proxies/`.
///
/// `attempt_output_path` names each attempt `.<stem>.<encoder>.<uuid>.mp4`
/// with a **fresh UUID every time**, and only `utils::fs::replace` renames one to
/// its final name. So an encode that is cancelled, crashes or is killed leaves
/// a file that nothing will ever publish, nothing will ever resume, and
/// `proxy_is_fresh` does not recognise — a 4K clip interrupted a few times
/// quietly parks several hundred MB there.
///
/// Only dot-prefixed `.mp4` files are removed, so a published
/// `<stem>.proxy.mp4` is never touched. Best-effort: a file that cannot be
/// removed (another process still writing it on Windows) is logged and left.
pub(crate) fn sweep_proxy_temp_files(project_dir: &Path) -> usize {
    let dir = project_dir.join("proxies");
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.starts_with('.') || !name.ends_with(".mp4") {
            continue;
        }
        match std::fs::remove_file(&path) {
            Ok(()) => {
                log::info!("removed orphaned proxy temp {}", path.display());
                removed += 1;
            }
            Err(error) => {
                log::warn!("could not remove proxy temp {}: {error}", path.display())
            }
        }
    }
    removed
}

#[allow(clippy::too_many_arguments)]
async fn run_proxy_attempt(
    window: &Window,
    ffmpeg: &Path,
    source: &Path,
    temp_output: &Path,
    scale: &str,
    duration_s: f64,
    video_path: &str,
    candidate: &EncoderCandidate,
    reported_progress: &mut f64,
) -> Result<(), String> {
    let mut command = Command::new(ffmpeg);
    command
        .args(["-hide_banner", "-nostats", "-y", "-i"])
        .arg(source)
        .args(["-vf", scale]);
    command
        .args(&candidate.args)
        .args([
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
        ])
        .args(["-progress", "pipe:2", "-loglevel", "error"])
        .arg(temp_output)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    // A proxy encode is long (minutes on a 4K clip) and entirely in the
    // background, so it is the FFmpeg most likely to still be running when the
    // window closes or the host dies. `kill_on_drop` covers dropping the
    // future (clip switch, cancellation); `tie_to_host` covers the host dying
    // without running any shutdown path.
    command.kill_on_drop(true);
    crate::utils::process::tie_to_host_tokio(&mut command);
    let mut child = command
        .spawn()
        .map_err(|error| format!("failed to spawn FFmpeg: {error}"))?;
    crate::utils::process::tie_tokio_child_to_host(&child);

    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "FFmpeg stderr unavailable".to_string())?;
    let mut lines = BufReader::new(stderr).lines();
    let mut last_err_line = String::new();
    while let Ok(Some(line)) = lines.next_line().await {
        if let Some(us) = line
            .strip_prefix("out_time_us=")
            .and_then(|value| value.parse::<i64>().ok())
        {
            if duration_s > 0.0 {
                let pct = (us as f64 / 1_000_000.0 / duration_s * 95.0).clamp(0.0, 95.0);
                if pct > *reported_progress {
                    *reported_progress = pct;
                    let _ = window.emit(
                        "proxy-progress",
                        ProxyProgressPayload {
                            video_path: video_path.to_string(),
                            progress: pct,
                        },
                    );
                }
            }
        } else if !line.starts_with("out_")
            && !line.starts_with("frame=")
            && !line.trim().is_empty()
            && !line.contains('=')
        {
            last_err_line = line;
        }
    }

    let status = child
        .wait()
        .await
        .map_err(|error| format!("FFmpeg wait failed: {error}"))?;
    if !status.success() {
        return Err(format!("FFmpeg exited with {status}: {last_err_line}"));
    }
    let probe = crate::inference::video::probe(ffmpeg, temp_output)
        .map_err(|error| format!("encoded output validation failed: {error}"))?;
    if probe.width.max(probe.height) > PROXY_LONG_EDGE as usize {
        return Err(format!(
            "encoded proxy exceeds {PROXY_LONG_EDGE}px long-edge cap: {}x{}",
            probe.width, probe.height
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proxy_path_is_under_project_proxies_dir() {
        let p = proxy_path_for(
            Path::new("/proj"),
            Path::new("/proj/clips/In-Possession_1.mp4"),
        );
        assert_eq!(p, PathBuf::from("/proj/proxies/In-Possession_1.proxy.mp4"));
    }

    #[test]
    fn missing_files_are_not_fresh() {
        assert!(!proxy_is_fresh(
            Path::new("/nope/proxy.mp4"),
            Path::new("/nope/src.mp4")
        ));
    }
    #[test]
    fn the_temp_sweep_removes_orphaned_partials_and_keeps_the_published_proxy() {
        let project = tempfile::tempdir().expect("tempdir");
        let proxies = project.path().join("proxies");
        std::fs::create_dir_all(&proxies).unwrap();

        // Two interrupted attempts: `attempt_output_path` picks a fresh UUID
        // every time, so neither will ever be resumed or published.
        let orphan_a = proxies.join(".match.proxy.h264_videotoolbox.abc123.mp4");
        let orphan_b = proxies.join(".match.proxy.libx264.def456.mp4");
        std::fs::write(&orphan_a, vec![0u8; 2048]).unwrap();
        std::fs::write(&orphan_b, vec![0u8; 2048]).unwrap();

        // The real thing, plus the frame index that lives in the same folder.
        let published = proxies.join("match.proxy.mp4");
        let index = proxies.join("match.index.json");
        std::fs::write(&published, vec![0u8; 4096]).unwrap();
        std::fs::write(&index, b"{}").unwrap();

        assert_eq!(sweep_proxy_temp_files(project.path()), 2);

        assert!(!orphan_a.exists());
        assert!(!orphan_b.exists());
        assert!(published.exists(), "a published proxy must survive");
        assert!(index.exists(), "the frame index must survive");
    }

    #[test]
    fn the_temp_sweep_is_a_no_op_without_a_proxies_directory() {
        let project = tempfile::tempdir().expect("tempdir");
        assert_eq!(sweep_proxy_temp_files(project.path()), 0);
    }
}
