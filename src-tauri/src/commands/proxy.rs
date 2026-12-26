//! Playback proxies for smooth 4K scrubbing.
//!
//! A "proxy" is a lower-resolution (long edge ≤ 1080p), fast-start H.264 copy
//! of a clip, stored under `<projectDir>/proxies/<source-hash>.proxy.mp4`. The
//! Telestration `<video>` element plays the proxy so 4K decode + canvas
//! compositing stay smooth; effects are authored in normalized [0,1]
//! coordinates and re-rendered at full resolution on export (`burn_in`), so
//! the proxy never touches output quality.
//!
//! An HDR clip gets a proxy at any size, in normal video: the colours of its
//! export. A Magnifier in the export takes its picture from there too.
//!
//! Homography-based effects (carpet arrows, distance lines) need the clip's
//! *source* resolution — not the proxy element's — which is why
//! [`get_proxy_status`] returns `source_width` / `source_height` for the
//! frontend to thread into the draw context.

use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use specta::{specta, Type};
use tauri::{Emitter, Window};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::RwLock;

use crate::commands::ffmpeg_encoder::{
    attempt_output_path, offline_encoder_candidates, EncoderCandidate, OfflineEncodeJob,
};
use crate::commands::video::get_ffmpeg_path;
use crate::error::{AppError, AppResult};
use crate::inference::video::probe;
use crate::utils::path::validate_path;

/// Long-edge cap for proxies — 1080p is the smoothness/quality sweet spot for
/// scrubbing and matches the detector's processing resolution.
const PROXY_LONG_EDGE: u32 = 1920;

/// Held for reading while a proxy is encoded.
static ENCODING: RwLock<()> = RwLock::const_new(());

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
    /// help (long edge ≤ cap) — unless it is HDR, the frontend just plays the
    /// original.
    pub source_is_small: bool,
    /// True when the clip is HDR (PQ or HLG). Its proxy is normal video.
    pub source_is_hdr: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProxyProgressPayload {
    video_path: String,
    progress: f64,
}

/// `<projectDir>/proxies/<source-hash>.proxy.mp4`.
///
/// `pub(crate)` because the AI decode path needs the same answer: it opens
/// the proxy instead of the 4K original, and it had its own copy of both this
/// and the freshness rule. A silent disagreement between them is the worst
/// kind — changing the filename or the rule here would just make tracking
/// fall back to full-resolution decode with no error, which reads as the
/// pipeline being slow rather than as a bug.
pub(crate) fn proxy_path_for(project_dir: &Path, video_path: &Path) -> PathBuf {
    // The inference caller can supply a non-canonical path. Include the
    // directory and extension so two camera feeds never share a proxy.
    let canonical = video_path.canonicalize();
    let source = canonical.as_deref().unwrap_or(video_path);
    let digest = Sha256::digest(source.as_os_str().as_encoded_bytes());
    project_dir
        .join("proxies")
        .join(format!("{digest:x}.proxy.mp4"))
}

/// A proxy is fresh when it is at least as new as its source (so
/// re-trimming / replacing a clip invalidates a stale proxy by mtime).
/// Earlier versions did not convert HDR clips; their proxies still carry the
/// tag and count as missing.
pub(crate) fn proxy_is_fresh(
    ffmpeg: &Path,
    proxy: &Path,
    source: &Path,
    source_is_hdr: bool,
) -> bool {
    let (Ok(pm), Ok(sm)) = (
        std::fs::metadata(proxy).and_then(|m| m.modified()),
        std::fs::metadata(source).and_then(|m| m.modified()),
    ) else {
        return false;
    };
    pm >= sm && (!source_is_hdr || probe(ffmpeg, proxy).is_ok_and(|p| p.hdr_to_bt709.is_none()))
}

#[tauri::command]
#[specta]
pub async fn get_proxy_status(
    app: tauri::AppHandle,
    project_dir: String,
    video_path: String,
) -> AppResult<ProxyStatus> {
    super::blocking::run(app, move |_| {
        let source = validate_path(&video_path)?;
        let project = validate_path(&project_dir)?;
        proxy_status(&get_ffmpeg_path()?, &project, &source)
    })
    .await
}

fn proxy_status(ffmpeg: &Path, project: &Path, source: &Path) -> AppResult<ProxyStatus> {
    let probe = probe(ffmpeg, source).map_err(|e| {
        AppError::InvalidFormat(format!("could not probe {}: {e}", source.display()))
    })?;
    let source_is_small = probe.width.max(probe.height) as u32 <= PROXY_LONG_EDGE;
    let source_is_hdr = probe.hdr_to_bt709.is_some();

    let proxy = proxy_path_for(project, source);
    let fresh = proxy_is_fresh(ffmpeg, &proxy, source, source_is_hdr);

    Ok(ProxyStatus {
        source_width: probe.width as u32,
        source_height: probe.height as u32,
        source_duration_ms: probe.duration_s * 1000.0,
        proxy_path: fresh.then(|| proxy.to_string_lossy().to_string()),
        // Only worth generating when the source is large or its colours change.
        needs_generation: !fresh && (!source_is_small || source_is_hdr),
        source_is_small,
        source_is_hdr,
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
    let report = |progress| {
        let _ = window.emit(
            "proxy-progress",
            ProxyProgressPayload {
                video_path: video_path.clone(),
                progress,
            },
        );
    };
    let proxy = make_proxy(
        &get_ffmpeg_path()?,
        &project,
        &source,
        &offline_encoder_candidates(OfflineEncodeJob::Proxy)?,
        report,
    )
    .await?;
    Ok(proxy.to_string_lossy().to_string())
}

async fn make_proxy(
    ffmpeg: &Path,
    project: &Path,
    source: &Path,
    candidates: &[EncoderCandidate],
    report: impl Fn(f64),
) -> AppResult<PathBuf> {
    // A clip that cannot be probed is encoded without a progress bar; FFmpeg
    // then says what is wrong with it.
    let (duration_s, hdr_to_bt709) = probe(ffmpeg, source)
        .map(|p| (p.duration_s, p.hdr_to_bt709))
        .unwrap_or_default();

    let proxy = proxy_path_for(project, source);
    if proxy_is_fresh(ffmpeg, &proxy, source, hdr_to_bt709.is_some()) {
        return Ok(proxy);
    }
    if let Some(parent) = proxy.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| AppError::Io(format!("could not create proxies dir: {e}")))?;
    }
    // The temp file of another clip's encode that still runs must stay.
    if let Ok(_none_running) = ENCODING.try_write() {
        sweep_proxy_temp_files(project);
    }
    let _encoding = ENCODING.read().await;

    let mut reported_progress = 0.0_f64;
    let mut failures = Vec::new();
    for candidate in candidates {
        let tmp = attempt_output_path(&proxy, candidate);
        let attempt = run_proxy_attempt(
            ffmpeg,
            source,
            &tmp,
            hdr_to_bt709.as_deref(),
            candidate,
            |encoded_s| {
                if duration_s > 0.0 {
                    let progress = (encoded_s / duration_s * 95.0).clamp(0.0, 95.0);
                    if progress > reported_progress {
                        reported_progress = progress;
                        report(progress);
                    }
                }
            },
        );
        match attempt.await {
            Ok(()) => {
                crate::utils::fs::replace(&tmp, &proxy)?;
                report(100.0);
                log::info!(
                    "Proxy encoded with {}: {}",
                    candidate.name(),
                    proxy.display()
                );
                return Ok(proxy);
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
/// `<source-hash>.proxy.mp4` is never touched. Best-effort: a file that cannot be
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

async fn run_proxy_attempt(
    ffmpeg: &Path,
    source: &Path,
    temp_output: &Path,
    hdr_to_bt709: Option<&str>,
    candidate: &EncoderCandidate,
    mut on_encoded: impl FnMut(f64),
) -> Result<(), String> {
    // Downscale to fit within the long-edge cap, preserving aspect, only
    // shrinking, even dims. HDR is converted after it: there is less to convert.
    let mut filters = format!(
        "scale=w='min({PROXY_LONG_EDGE},iw)':h='min({PROXY_LONG_EDGE},ih)'\
         :force_original_aspect_ratio=decrease:force_divisible_by=2"
    );
    let mut command = Command::new(ffmpeg);
    command
        .args(["-hide_banner", "-nostats", "-y", "-i"])
        .arg(source);
    if let Some(conversion) = hdr_to_bt709 {
        filters = format!("{filters},{conversion}");
        // The export finds pictures of the original in this file by their time,
        // which is rounded to the frame rate otherwise.
        command.args(["-enc_time_base:v", "demux"]);
    }
    command.args(["-vf", &filters]);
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
            on_encoded(us as f64 / 1_000_000.0);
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
    let probe = probe(ffmpeg, temp_output)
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
    use crate::commands::ffmpeg_encoder::EncoderKind;
    use crate::inference::video::hdr_clip;

    fn x264() -> [EncoderCandidate; 1] {
        [EncoderCandidate {
            kind: EncoderKind::X264,
            args: ["-c:v", "libx264", "-preset", "ultrafast"]
                .map(String::from)
                .to_vec(),
        }]
    }

    /// Runs FFmpeg to make `path`.
    fn make(ffmpeg: &Path, args: &str, path: &Path) {
        let run = std::process::Command::new(ffmpeg)
            .args(["-v", "error", "-y"])
            .args(args.split_whitespace())
            .arg(path)
            .output()
            .unwrap();
        assert!(run.status.success(), "{args}: {run:?}");
    }

    #[tokio::test]
    async fn an_hdr_clip_gets_a_normal_proxy_at_any_size() {
        let Some(ffmpeg) = hdr_clip::ffmpeg() else {
            return;
        };
        let project = tempfile::tempdir().unwrap();
        std::fs::create_dir(project.path().join("proxies")).unwrap();
        for (size, shrunk_to) in [
            ("640x360", (640, 360)),
            ("1080x1920", (1080, 1920)),
            ("2560x1440", (1920, 1080)),
        ] {
            let clip = project.path().join(format!("{size}.mp4"));
            hdr_clip::make(&ffmpeg, &clip, size);
            // Earlier versions left the tag on it.
            let proxy = proxy_path_for(project.path(), &clip);
            std::fs::copy(&clip, &proxy).unwrap();
            let before = proxy_status(&ffmpeg, project.path(), &clip).unwrap();
            assert!(before.source_is_hdr && before.needs_generation, "{size}");
            assert_eq!(before.proxy_path, None);

            let made = make_proxy(&ffmpeg, project.path(), &clip, &x264(), |_| {}).await;
            assert_eq!(made.unwrap(), proxy);
            hdr_clip::assert_converted(&ffmpeg, &proxy);
            let made = probe(&ffmpeg, &proxy).unwrap();
            assert_eq!((made.width, made.height), shrunk_to);
            let after = proxy_status(&ffmpeg, project.path(), &clip).unwrap();
            assert!(!after.needs_generation, "{size}");
            assert_eq!(after.proxy_path.as_deref(), proxy.to_str());
        }
    }

    #[tokio::test]
    async fn a_normal_clip_gets_a_proxy_only_when_it_is_large() {
        let Ok(ffmpeg) = get_ffmpeg_path() else {
            return;
        };
        let project = tempfile::tempdir().unwrap();
        for (size, large) in [("1920x1080", false), ("2560x1440", true)] {
            let clip = project.path().join(format!("{size}.mp4"));
            let source = format!(
                "-f lavfi -i color=red:s={size}:r=25:d=0.2 -vf setparams=colorspace=smpte170m
                 -c:v libx264 -preset ultrafast -pix_fmt yuv420p"
            );
            make(&ffmpeg, &source, &clip);
            let status = proxy_status(&ffmpeg, project.path(), &clip).unwrap();
            assert_eq!(status.needs_generation, large);
            assert!(!status.source_is_hdr);
            if !large {
                continue;
            }
            let steps = std::cell::RefCell::new(Vec::new());
            let report = |progress| steps.borrow_mut().push(progress);
            let proxy = make_proxy(&ffmpeg, project.path(), &clip, &x264(), report)
                .await
                .unwrap();
            let made = probe(&ffmpeg, &proxy).unwrap();
            assert_eq!((made.width, made.height), (1920, 1080));
            assert_eq!(steps.borrow().last(), Some(&100.0));
            let described = std::process::Command::new(&ffmpeg)
                .arg("-i")
                .arg(&proxy)
                .output()
                .unwrap();
            assert!(String::from_utf8_lossy(&described.stderr).contains("smpte170m"));
        }
    }

    /// A Magnifier in the export asks the proxy for a picture by the time it has in the clip. A
    /// phone's pictures do not lie on an even grid.
    #[tokio::test]
    async fn the_pictures_of_an_hdr_clip_keep_their_times() {
        let Some(ffmpeg) = hdr_clip::ffmpeg() else {
            return;
        };
        let project = tempfile::tempdir().unwrap();
        let clip = project.path().join("phone.mp4");
        make(
            &ffmpeg,
            "-f lavfi -i testsrc2=s=320x180:r=30:d=2
             -vf settb=1/600,setpts='N*20+trunc(4*sin(N))',setparams=color_trc=arib-std-b67
             -fps_mode passthrough -enc_time_base 1/600 -video_track_timescale 600
             -c:v libx264 -pix_fmt yuv420p",
            &clip,
        );
        let proxy = make_proxy(&ffmpeg, project.path(), &clip, &x264(), |_| {})
            .await
            .unwrap();
        let times = |path: &Path| {
            let run = std::process::Command::new(&ffmpeg)
                .arg("-i")
                .arg(path)
                .args(["-vf", "showinfo", "-fps_mode", "passthrough"])
                .args(["-f", "null", "-"])
                .output()
                .unwrap();
            String::from_utf8_lossy(&run.stderr)
                .split("pts_time:")
                .skip(1)
                .map(|rest| rest.split_whitespace().next().unwrap().to_string())
                .collect::<Vec<_>>()
        };
        assert_eq!(times(&proxy), times(&clip));
        assert_eq!(times(&clip).len(), 60);
    }

    #[tokio::test]
    async fn the_temp_file_of_another_encode_stays_while_it_runs() {
        let Ok(ffmpeg) = get_ffmpeg_path() else {
            return;
        };
        let project = tempfile::tempdir().unwrap();
        let other = project
            .path()
            .join("proxies")
            .join(".other.proxy.libx264.0.mp4");
        std::fs::create_dir(other.parent().unwrap()).unwrap();
        std::fs::write(&other, b"being written").unwrap();
        let clip = project.path().join("clip.mp4");
        make(
            &ffmpeg,
            "-f lavfi -i color=red:s=320x180:r=25:d=0.2 -c:v libx264 -pix_fmt yuv420p",
            &clip,
        );

        let _running = ENCODING.read().await;
        make_proxy(&ffmpeg, project.path(), &clip, &x264(), |_| {})
            .await
            .unwrap();
        assert!(other.exists());
    }

    #[test]
    fn proxy_path_is_under_project_proxies_dir() {
        let p = proxy_path_for(
            Path::new("/proj"),
            Path::new("/proj/clips/In-Possession_1.mp4"),
        );
        assert_eq!(p.parent(), Some(Path::new("/proj/proxies")));
        assert!(p.to_string_lossy().ends_with(".proxy.mp4"));
    }

    #[test]
    fn proxy_identity_includes_source_directory_and_extension() {
        let project = Path::new("/project");
        let path = |name| proxy_path_for(project, Path::new(name));
        let first = path("/camera-a/match.mp4");
        assert_ne!(first, path("/camera-b/match.mp4"));
        assert_ne!(first, path("/camera-a/match.mov"));
        assert_ne!(first, project.join("proxies/match.proxy.mp4"));
        assert_eq!(first, path("/camera-a/match.mp4"));
    }

    #[test]
    fn missing_files_are_not_fresh() {
        assert!(!proxy_is_fresh(
            Path::new("/nope/ffmpeg"),
            Path::new("/nope/proxy.mp4"),
            Path::new("/nope/src.mp4"),
            false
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
