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
fn proxy_path_for(project_dir: &Path, video_path: &Path) -> PathBuf {
    let stem = video_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "clip".to_string());
    project_dir
        .join("proxies")
        .join(format!("{stem}.proxy.mp4"))
}

/// A proxy is fresh when it exists and is at least as new as its source (so
/// re-trimming / replacing a clip invalidates a stale proxy by mtime).
fn proxy_is_fresh(proxy: &Path, source: &Path) -> bool {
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
    let fresh = proxy.exists() && proxy_is_fresh(&proxy, &source);

    Ok(ProxyStatus {
        source_width: probe.width as u32,
        source_height: probe.height as u32,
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
    if proxy.exists() && proxy_is_fresh(&proxy, &source) {
        return Ok(proxy.to_string_lossy().to_string());
    }
    if let Some(parent) = proxy.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| AppError::Io(format!("could not create proxies dir: {e}")))?;
    }

    // Probe duration for progress; a failure here just means no progress bar.
    let duration_s = crate::inference::video::probe(&ffmpeg, &source)
        .map(|p| p.duration_s)
        .unwrap_or(0.0);

    // Encode to a temp file, then atomically rename — a crash mid-encode never
    // leaves a truncated proxy that would be treated as "fresh".
    let tmp = proxy.with_extension("mp4.part");

    // Downscale to fit within the long-edge cap, preserving aspect, only
    // shrinking (`force_original_aspect_ratio=decrease`), even dims
    // (`force_divisible_by=2`).
    let scale = format!(
        "scale={PROXY_LONG_EDGE}:{PROXY_LONG_EDGE}:force_original_aspect_ratio=decrease:force_divisible_by=2"
    );
    let mut child = Command::new(&ffmpeg)
        .args(["-hide_banner", "-nostats", "-y", "-i"])
        .arg(&source)
        .args(["-vf", &scale])
        .args([
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "25",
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
        .arg(&tmp)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| AppError::Internal(format!("failed to spawn ffmpeg for proxy: {e}")))?;

    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| AppError::Internal("ffmpeg stderr unavailable".into()))?;

    // `-progress pipe:2` prints `out_time_ms=…` lines; convert to a percentage.
    let mut lines = BufReader::new(stderr).lines();
    let mut last_err_line = String::new();
    while let Ok(Some(line)) = lines.next_line().await {
        if let Some(us) = line
            .strip_prefix("out_time_us=")
            .and_then(|v| v.parse::<i64>().ok())
        {
            if duration_s > 0.0 {
                let pct = (us as f64 / 1_000_000.0 / duration_s * 100.0).clamp(0.0, 100.0);
                let _ = window.emit(
                    "proxy-progress",
                    ProxyProgressPayload {
                        video_path: video_path.clone(),
                        progress: pct,
                    },
                );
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
        .map_err(|e| AppError::Internal(format!("ffmpeg proxy wait failed: {e}")))?;
    if !status.success() {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::Internal(format!(
            "ffmpeg proxy encode failed ({status}): {last_err_line}"
        )));
    }

    std::fs::rename(&tmp, &proxy)
        .map_err(|e| AppError::Io(format!("could not finalize proxy: {e}")))?;
    let _ = window.emit(
        "proxy-progress",
        ProxyProgressPayload {
            video_path,
            progress: 100.0,
        },
    );
    Ok(proxy.to_string_lossy().to_string())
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
}
