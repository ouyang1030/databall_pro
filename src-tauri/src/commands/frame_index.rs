//! Per-frame PTS index for frame-accurate seek / stepping.
//!
//! HTML `<video>` seeking is time-based and keyframe-anchored, so "step one
//! frame" via a hardcoded `1/30 s` nudge lands on the wrong frame at 25/24 fps
//! or on variable-frame-rate content. This builds the clip's exact
//! presentation-timestamp list once (decoding through ffmpeg's `showinfo`,
//! discarding pixels via the `null` muxer) and caches it as JSON next to the
//! proxy, so the playback bar can seek to `ptsMs[n]` for a true frame step.
//!
//! Short trimmed clips make the one-off decode cheap; the frontend builds it in
//! the background and falls back to fps math until it lands.

use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde::{Deserialize, Serialize};
use specta::{specta, Type};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

use crate::commands::video::get_ffmpeg_path;
use crate::error::{AppError, AppResult};
use crate::utils::path::validate_path;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FrameIndex {
    /// Nominal frames-per-second from the container (fallback when `pts_ms` is
    /// empty). 0.0 when unknown.
    pub fps: f64,
    /// Number of decoded video frames.
    pub count: u32,
    /// Presentation timestamp of each frame in milliseconds, ascending.
    pub pts_ms: Vec<i64>,
}

fn index_path_for(project_dir: &Path, video_path: &Path) -> PathBuf {
    let stem = video_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "clip".to_string());
    project_dir
        .join("proxies")
        .join(format!("{stem}.index.json"))
}

fn is_fresh(index: &Path, source: &Path) -> bool {
    let (Ok(im), Ok(sm)) = (
        std::fs::metadata(index).and_then(|m| m.modified()),
        std::fs::metadata(source).and_then(|m| m.modified()),
    ) else {
        return false;
    };
    im >= sm
}

/// Build (or load from cache) the frame index for `video_path`.
#[tauri::command]
#[specta]
pub async fn build_frame_index(project_dir: String, video_path: String) -> AppResult<FrameIndex> {
    let source = validate_path(&video_path)?;
    let project = validate_path(&project_dir)?;
    let cache = index_path_for(&project, &source);

    if cache.exists() && is_fresh(&cache, &source) {
        if let Ok(bytes) = std::fs::read(&cache) {
            if let Ok(index) = serde_json::from_slice::<FrameIndex>(&bytes) {
                return Ok(index);
            }
        }
    }

    let ffmpeg = get_ffmpeg_path()?;
    let fps = crate::inference::video::probe(&ffmpeg, &source)
        .map(|p| p.fps)
        .unwrap_or(0.0);

    // Decode every frame, print showinfo (which carries `pts_time`), discard
    // pixels via the null muxer — much cheaper than piping rawvideo.
    let mut child = Command::new(&ffmpeg)
        .args(["-hide_banner", "-nostats", "-i"])
        .arg(&source)
        .args(["-map", "0:v:0", "-an", "-vf", "showinfo", "-f", "null", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| AppError::Internal(format!("failed to spawn ffmpeg for frame index: {e}")))?;

    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| AppError::Internal("ffmpeg stderr unavailable".into()))?;
    let pts_re = regex::Regex::new(r"pts_time:([0-9.eE+-]+)").expect("static regex");
    let mut pts_ms: Vec<i64> = Vec::new();
    let mut lines = BufReader::new(stderr).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        if let Some(c) = pts_re.captures(&line) {
            if let Ok(secs) = c[1].parse::<f64>() {
                pts_ms.push((secs * 1000.0).round() as i64);
            }
        }
    }

    let status = child
        .wait()
        .await
        .map_err(|e| AppError::Internal(format!("ffmpeg frame-index wait failed: {e}")))?;
    if !status.success() {
        return Err(AppError::Internal(
            "ffmpeg frame-index decode failed".into(),
        ));
    }
    // showinfo can emit frames out of decode order for B-frames; sort so the
    // list is strictly ascending in presentation time.
    pts_ms.sort_unstable();

    let index = FrameIndex {
        fps,
        count: pts_ms.len() as u32,
        pts_ms,
    };

    // Best-effort cache — a write failure just means we rebuild next time.
    if let Some(parent) = cache.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_vec(&index) {
        let _ = std::fs::write(&cache, json);
    }
    Ok(index)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn index_path_is_under_project_proxies() {
        let p = index_path_for(Path::new("/proj"), Path::new("/proj/clips/A.mp4"));
        assert_eq!(p, PathBuf::from("/proj/proxies/A.index.json"));
    }
}
