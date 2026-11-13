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
use sha2::{Digest, Sha256};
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
    // A custom clips directory can contain `camera-a/match.mp4` and
    // `camera-b/match.mp4`. Basename-only caching made those clips overwrite
    // each other's PTS index and caused incorrect frame stepping.
    let digest = Sha256::digest(video_path.to_string_lossy().as_bytes());
    let path_hash = digest[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    project_dir
        .join("proxies")
        .join(format!("{stem}-{path_hash}.index.json"))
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
/// The cached index for `source` (both paths canonical), when one exists and
/// is not older than the video. Never decodes: callers that must not spawn
/// FFmpeg — data exports — use this and fall back to the fps ladder, exactly as
/// the player does before its index arrives.
pub fn cached_frame_index(project: &Path, source: &Path) -> Option<FrameIndex> {
    let cache = index_path_for(project, source);
    if !is_fresh(&cache, source) {
        return None;
    }
    let bytes = std::fs::read(&cache).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// The clip's container frame rate, or 0.0 when its stream line states none.
///
/// Read from the header, so it answers at once, where [`build_frame_index`]
/// decodes the whole clip — minutes for a full match. The player numbers
/// frames at this rate until the index lands; without it the only rate it has
/// meanwhile is an assumed 30 fps, and a tag made on a 25 fps match in those
/// minutes is saved a fifth too late.
#[tauri::command]
#[specta]
pub async fn probe_frame_rate(app: tauri::AppHandle, video_path: String) -> AppResult<f64> {
    crate::commands::blocking::run(app, move |_| {
        let source = validate_path(&video_path)?;
        Ok(container_fps(&get_ffmpeg_path()?, &source))
    })
    .await
}

fn container_fps(ffmpeg: &Path, source: &Path) -> f64 {
    crate::inference::video::probe(ffmpeg, source)
        .map(|p| p.fps)
        .unwrap_or(0.0)
}

#[tauri::command]
#[specta]
pub async fn build_frame_index(project_dir: String, video_path: String) -> AppResult<FrameIndex> {
    let source = validate_path(&video_path)?;
    let project = validate_path(&project_dir)?;
    let cache = index_path_for(&project, &source);

    if let Some(index) = cached_frame_index(&project, &source) {
        return Ok(index);
    }

    let ffmpeg = get_ffmpeg_path()?;
    let index = decode_frame_index(&ffmpeg, &source).await?;

    // Best-effort cache — a write failure just means we rebuild next time.
    if let Some(parent) = cache.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_vec(&index) {
        let _ = std::fs::write(&cache, json);
    }
    Ok(index)
}

async fn decode_frame_index(ffmpeg: &Path, source: &Path) -> AppResult<FrameIndex> {
    let fps = container_fps(ffmpeg, source);

    // Decode every frame, print showinfo (which carries `pts_time`), discard
    // pixels via the null muxer — much cheaper than piping rawvideo.
    let mut command = Command::new(ffmpeg);
    command
        .args(["-hide_banner", "-nostats", "-i"])
        .arg(source)
        .args(["-map", "0:v:0", "-an", "-vf", "showinfo", "-f", "null", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    // Same reasoning as the proxy encode: a full decode pass outlives a lot of
    // user actions, and nothing else was stopping it.
    command.kill_on_drop(true);
    crate::utils::process::tie_to_host_tokio(&mut command);
    let mut child = command
        .spawn()
        .map_err(|e| AppError::Internal(format!("failed to spawn ffmpeg for frame index: {e}")))?;
    crate::utils::process::tie_tokio_child_to_host(&child);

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

    Ok(FrameIndex {
        fps,
        count: pts_ms.len() as u32,
        pts_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn media_fixture(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join("frame_index")
            .join(name)
    }

    fn assert_strict_pts(index: &FrameIndex) {
        assert_eq!(index.count as usize, index.pts_ms.len());
        assert!(
            index.pts_ms.windows(2).all(|pair| pair[0] < pair[1]),
            "PTS must be strictly increasing: {:?}",
            index.pts_ms
        );
    }

    #[test]
    fn index_path_is_under_project_proxies() {
        let p = index_path_for(Path::new("/proj"), Path::new("/proj/clips/A.mp4"));
        assert_eq!(p.parent(), Some(Path::new("/proj/proxies")));
        assert!(p
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with("A-") && name.ends_with(".index.json")));
    }

    #[test]
    fn cached_index_is_read_only_when_fresh() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path();
        let source = project.join("match.mp4");
        std::fs::write(&source, b"video").unwrap();
        assert!(
            cached_frame_index(project, &source).is_none(),
            "no cache yet"
        );

        let cache = index_path_for(project, &source);
        std::fs::create_dir_all(cache.parent().unwrap()).unwrap();
        let index = FrameIndex {
            fps: 25.0,
            count: 2,
            pts_ms: vec![0, 40],
        };
        std::fs::write(&cache, serde_json::to_vec(&index).unwrap()).unwrap();
        assert_eq!(
            cached_frame_index(project, &source).unwrap().pts_ms,
            vec![0, 40]
        );

        // A video newer than its index makes the cache stale.
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(60);
        std::fs::File::options()
            .write(true)
            .open(&source)
            .unwrap()
            .set_modified(later)
            .unwrap();
        assert!(cached_frame_index(project, &source).is_none());
    }

    #[test]
    fn same_basename_in_different_directories_has_distinct_cache_path() {
        let project = Path::new("/proj");
        let a = index_path_for(project, Path::new("/clips/camera-a/match.mp4"));
        let b = index_path_for(project, Path::new("/clips/camera-b/match.mp4"));
        assert_ne!(a, b);
    }

    #[tokio::test]
    async fn indexes_real_cfr_fixtures_at_24_25_2997_and_60_fps() {
        let ffmpeg = crate::commands::video::get_ffmpeg_path().expect("ffmpeg is required");
        let fixtures = [
            ("cfr-24.mkv", 24.0, 42.0),
            ("cfr-25.mkv", 25.0, 40.0),
            ("cfr-2997.mkv", 30_000.0 / 1001.0, 1001.0 / 30.0),
            ("cfr-60.mkv", 60.0, 1000.0 / 60.0),
        ];

        for (name, expected_fps, expected_delta_ms) in fixtures {
            let index = decode_frame_index(&ffmpeg, &media_fixture(name))
                .await
                .unwrap_or_else(|error| panic!("failed to index {name}: {error}"));
            assert_eq!(index.count, 8, "unexpected frame count for {name}");
            assert!(
                (index.fps - expected_fps).abs() < 0.02,
                "{name}: {}",
                index.fps
            );
            assert_strict_pts(&index);
            for pair in index.pts_ms.windows(2) {
                let delta = (pair[1] - pair[0]) as f64;
                assert!(
                    (delta - expected_delta_ms).abs() <= 1.1,
                    "unexpected {name} frame delta: {delta}"
                );
            }
        }
    }

    /// A browser-recorded WebM has no duration in its header, so nothing can
    /// be derived from `duration × fps`. Counting decoded frames is the only
    /// count there is, and it must not come up short or empty.
    #[tokio::test]
    async fn indexes_a_webm_that_carries_no_duration() {
        let ffmpeg = crate::commands::video::get_ffmpeg_path().expect("ffmpeg is required");
        let fixture = media_fixture("no-duration.webm");
        let probe = crate::inference::video::probe(&ffmpeg, &fixture).expect("fixture probes");
        assert_eq!(
            probe.duration_s, 0.0,
            "fixture must stay duration-less — regenerate it through a pipe"
        );

        let index = decode_frame_index(&ffmpeg, &fixture)
            .await
            .expect("duration-less WebM should decode");
        assert_eq!(index.count, 8);
        assert!((index.fps - 25.0).abs() < 0.02, "{}", index.fps);
        assert_strict_pts(&index);
        assert_eq!(index.pts_ms.last().copied(), Some(280));
    }

    #[tokio::test]
    async fn indexes_real_vfr_fixture_without_collapsing_irregular_pts() {
        let ffmpeg = crate::commands::video::get_ffmpeg_path().expect("ffmpeg is required");
        let index = decode_frame_index(&ffmpeg, &media_fixture("vfr.mkv"))
            .await
            .expect("VFR fixture should decode");

        assert_eq!(index.count, 6);
        assert_strict_pts(&index);
        let deltas: Vec<i64> = index
            .pts_ms
            .windows(2)
            .map(|pair| pair[1] - pair[0])
            .collect();
        assert!(
            deltas.windows(2).any(|pair| pair[0] != pair[1]),
            "fixture must remain variable-frame-rate: {deltas:?}"
        );
        assert!(deltas.iter().copied().max().unwrap_or_default() >= 4 * 33);
    }
}
