//! Video decode via the bundled FFmpeg binary — the native replacement for
//! the sidecar's PyAV `VideoSource` (streaming, phase 2).
//!
//! Layering: this module takes the ffmpeg path as a *parameter* (resolved by
//! the command layer via `commands::video::get_ffmpeg_path`) so the inference
//! crate never depends upward on Tauri state.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use super::frame::BgrFrame;
use super::{InferenceError, InferenceResult};

/// Long-edge cap for the streaming decoder — matches the Python
/// `VideoSource.DEFAULT_TARGET_MAX_DIM` and, more importantly, the detector's
/// training pipeline (1920×1080 → straight resize to 1288²). Lowering this
/// inserts an extra stretch between training and inference and produces
/// pole-shaped bboxes; raising it just wastes decode bandwidth.
pub const DEFAULT_TARGET_MAX_DIM: usize = 1920;

const STDERR_TAIL_LINES: usize = 8;

#[derive(Debug, Clone, PartialEq)]
pub struct VideoProbe {
    pub width: usize,
    pub height: usize,
    /// 0.0 when the stream line carries no fps (callers must fall back).
    pub fps: f64,
    /// 0.0 when unknown.
    pub duration_s: f64,
    /// For an HDR picture, the filter that turns it into normal video. The tag decides (PQ or
    /// HLG), not the bit depth: clips cut by earlier versions have 8 bits and carry it too.
    pub hdr_to_bt709: Option<String>,
}

/// Probe a video's dimensions / fps / duration by parsing `ffmpeg -i` stream
/// metadata. (ffprobe isn't bundled with the app; ffmpeg prints the same
/// stream line.)
pub fn probe(ffmpeg: &Path, video_path: &Path) -> InferenceResult<VideoProbe> {
    probe_with(ffmpeg, video_path, Command::output)
}

pub(crate) fn probe_with(
    ffmpeg: &Path,
    video_path: &Path,
    run: impl FnOnce(&mut Command) -> std::io::Result<std::process::Output>,
) -> InferenceResult<VideoProbe> {
    let output = run(crate::utils::process::tied_command(ffmpeg)
        .args(["-hide_banner", "-i"])
        .arg(video_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped()))
    .map_err(|e| InferenceError::Video(format!("failed to spawn ffmpeg probe: {e}")))?;
    // `ffmpeg -i` with no output exits non-zero by design; only the parsed
    // stderr matters.
    let stderr = String::from_utf8_lossy(&output.stderr);
    if let Some(probe) = parse_probe(&stderr) {
        return Ok(probe);
    }
    // No parseable stream line. This is almost always ffmpeg itself failing to
    // run (a broken install — e.g. a `brew upgrade` leaving ffmpeg linked
    // against a missing dylib), NOT a bad video. Surface ffmpeg's own words so
    // the real cause is visible instead of a misleading "bad video" message.
    let looks_like_launch_failure = !stderr.contains("Video:")
        && (stderr.contains("dyld")
            || stderr.contains("Library not loaded")
            || stderr.contains("image not found")
            || stderr.trim().is_empty());
    let detail: String = stderr
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .take(3)
        .collect::<Vec<_>>()
        .join(" | ");
    Err(InferenceError::Video(if looks_like_launch_failure {
        format!(
            "ffmpeg failed to run (broken install?) — reinstall it (e.g. `brew reinstall ffmpeg`). \
             ffmpeg said: {}",
            if detail.is_empty() { "<no output>" } else { &detail }
        )
    } else {
        format!(
            "could not parse video info for {} — ffmpeg said: {detail}",
            video_path.display()
        )
    }))
}

/// Whether the stream described up to here is shown turned by a quarter, by the
/// rest of its description. Phones store a video filmed upright lying down with a
/// note to turn it, which FFmpeg and the webview follow.
fn is_shown_turned<'a>(rest: impl Iterator<Item = &'a str>) -> bool {
    let turn =
        regex::Regex::new(r"(?i)display ?matrix: rotation of (-?[\d.]+)").expect("static regex");
    rest.take_while(|line| !line.contains("Stream #"))
        .find_map(|line| turn.captures(line)?[1].parse::<f64>().ok())
        .is_some_and(|degrees| (degrees.abs() % 180.0 - 90.0).abs() < 1.0)
}

/// `perceptual` keeps the detail in what is brighter than normal white, such as clouds. FFmpeg
/// has these options since version 8.
///
/// The tags are set again because some files carry them only in the container, and their pictures
/// reach the filter without. HDR without the first two is BT.2020.
fn hdr_to_bt709(matrix: &str, primaries: &str, transfer: &str) -> String {
    let matrix = if matrix == "unknown" {
        "bt2020nc"
    } else {
        matrix
    };
    let primaries = if primaries == "unknown" {
        "bt2020"
    } else {
        primaries
    };
    format!(
        "setparams=colorspace={matrix}:color_primaries={primaries}:color_trc={transfer},\
         scale=out_transfer=bt709:out_primaries=bt709:out_color_matrix=bt709:out_range=tv\
         :intent=perceptual,format=yuv420p"
    )
}

/// Extract `WxH` (+ fps, duration, HDR) from ffmpeg stream-info lines, e.g.
/// `Stream #0:0(und): Video: h264 (High) ..., 1920x1080 [SAR 1:1 ...], 25 fps`.
/// Only `Video:` lines are considered for dimensions/fps so an audio stream
/// can't confuse it.
pub(crate) fn parse_probe(ffmpeg_stderr: &str) -> Option<VideoProbe> {
    let dims = regex::Regex::new(r"(\d{2,5})x(\d{2,5})").expect("static regex");
    let fps_re = regex::Regex::new(r"([\d.]+) fps").expect("static regex");
    let dur_re =
        regex::Regex::new(r"Duration: (\d+):(\d{2}):(\d{2}(?:\.\d+)?)").expect("static regex");
    // As in `yuv420p10le(tv, bt2020nc/bt2020/arib-std-b67, progressive)`.
    let hdr =
        regex::Regex::new(r"([\w-]+)/([\w-]+)/(smpte2084|arib-std-b67)\b").expect("static regex");

    let mut duration_s = 0.0;
    if let Some(c) = dur_re.captures(ffmpeg_stderr) {
        let h: f64 = c[1].parse().unwrap_or(0.0);
        let m: f64 = c[2].parse().unwrap_or(0.0);
        let s: f64 = c[3].parse().unwrap_or(0.0);
        duration_s = h * 3600.0 + m * 60.0 + s;
    }

    let mut lines = ffmpeg_stderr.lines();
    while let Some(line) = lines.next() {
        if !line.contains("Video:") {
            continue;
        }
        for capture in dims.captures_iter(line) {
            let mut width: usize = capture[1].parse().ok()?;
            let mut height: usize = capture[2].parse().ok()?;
            // Skip false positives like "0x1234" hex-ish tags: real video
            // dimensions are even and ≥ 64 in practice.
            if width >= 64 && height >= 64 {
                let fps = fps_re
                    .captures(line)
                    .and_then(|c| c[1].parse::<f64>().ok())
                    .unwrap_or(0.0);
                if is_shown_turned(lines) {
                    std::mem::swap(&mut width, &mut height);
                }
                return Some(VideoProbe {
                    width,
                    height,
                    fps,
                    duration_s,
                    hdr_to_bt709: hdr
                        .captures(line)
                        .map(|tags| hdr_to_bt709(&tags[1], &tags[2], &tags[3])),
                });
            }
        }
    }
    None
}

/// Pick the cheapest decode source for an inference pass: the clip's playback
/// **proxy** (`<project_dir>/proxies/<source-hash>.proxy.mp4`) when a fresh one exists,
/// else the original. Returns `(decode_path, source_override)` where
/// `source_override` is `Some(original_dims)` only when decoding a proxy — that
/// keeps [`FrameStream`] outputs in source-pixel space. Decoding a ~1080p proxy
/// instead of 4K is the dominant per-frame cost for tracking + calibration.
///
/// `project_dir` is the project the editor has open, which is where it builds
/// proxies — not something to read off the clip's path: a clip from a custom
/// folder has its proxy in the project too, and deriving the project as "two
/// parents up" sent those clips back to full-resolution decode.
pub fn resolve_decode_source(
    ffmpeg: &Path,
    project_dir: &Path,
    clip_path: &Path,
) -> (std::path::PathBuf, Option<(usize, usize)>) {
    let source = probe(ffmpeg, clip_path).ok();
    // The path and the freshness rule come from `commands::proxy`, which owns
    // them — this module used to carry its own copy of both, and a divergence
    // would silently drop the pipeline back to full-resolution decode rather
    // than raising anything.
    let proxy = crate::commands::proxy::proxy_path_for(project_dir, clip_path);
    match source {
        Some(source)
            if crate::commands::proxy::proxy_is_fresh(
                ffmpeg,
                &proxy,
                clip_path,
                source.hdr_to_bt709.is_some(),
            ) =>
        {
            (proxy, Some((source.width, source.height)))
        }
        _ => (clip_path.to_path_buf(), None),
    }
}

/// The project a probe clip from `<project>/clips/` belongs to — for the
/// measurement tests that take a bare clip path.
#[cfg(test)]
pub(crate) fn project_of_clips_folder(clip: &Path) -> &Path {
    clip.parent()
        .and_then(Path::parent)
        .unwrap_or_else(|| Path::new("."))
}

// ─── Streaming decoder (phase 2) ────────────────────────────────────────────

/// One decoded, downscaled frame from a [`FrameStream`].
pub struct StreamFrame {
    /// Output index (after frame skipping) — what checkpoint code keys on.
    pub index: u64,
    /// Source presentation time in ms (from ffmpeg `showinfo`; falls back to
    /// `index * frame_skip / fps` when pts aren't available).
    pub ts_ms: i64,
    pub image: BgrFrame,
    /// `source_dim / processed_dim` — multiply detector output by this to get
    /// source-space pixels (the calibration's coordinate system).
    pub scale: f64,
}

/// Streaming FFmpeg rawvideo decoder with frame skipping and a long-edge
/// downscale — the native replacement for the Python `VideoSource`.
///
/// Frame skipping and scaling run inside ffmpeg
/// (`select=not(mod(n\,K)),scale=…`), so skipped frames never cross the pipe
/// and never pay the scale cost. Per-frame source timestamps come from a
/// `showinfo` filter appended to the chain, parsed off stderr on a helper
/// thread; if that parsing ever yields nothing (ffmpeg build differences) the
/// stream degrades to constant-fps timestamps instead of stalling.
pub struct FrameStream {
    child: Child,
    stdout: ChildStdout,
    pts_rx: mpsc::Receiver<f64>,
    stderr_tail: Arc<Mutex<VecDeque<String>>>,
    stderr_thread: Option<JoinHandle<()>>,
    finished: bool,
    pts_fallback: bool,
    probe: VideoProbe,
    processed_w: usize,
    processed_h: usize,
    scale: f64,
    frame_skip: u32,
    index: u64,
}

impl FrameStream {
    /// Open a decoding stream.
    ///
    /// `source_override` carries the ORIGINAL clip's dimensions when
    /// `video_path` is a lower-resolution **proxy** we decode for speed: the
    /// emitted `StreamFrame.scale` then maps processed pixels → *source* pixels
    /// (the calibration's coordinate space) instead of proxy pixels, so every
    /// downstream consumer keeps working unchanged. `None` = `video_path` is
    /// the source itself (scale derived from it, the original behavior).
    pub fn open(
        ffmpeg: &Path,
        video_path: &Path,
        frame_skip: u32,
        target_max_dim: usize,
        source_override: Option<(usize, usize)>,
    ) -> InferenceResult<Self> {
        let probe = probe(ffmpeg, video_path)?;
        let frame_skip = frame_skip.max(1);
        let target_max_dim = target_max_dim.max(360);

        // Downscale factor applied to the *decoded* file (proxy or source).
        let long_axis = probe.width.max(probe.height);
        let decode_scale = if long_axis > target_max_dim {
            long_axis as f64 / target_max_dim as f64
        } else {
            1.0
        };
        let processed_w = (probe.width as f64 / decode_scale).round() as usize;
        let processed_h = (probe.height as f64 / decode_scale).round() as usize;

        // `scale`: processed pixels → SOURCE pixels. For a proxy that's
        // source_long / processed_long; otherwise it's just `decode_scale`.
        let scale = match source_override {
            Some((sw, sh)) if sw > 0 && sh > 0 && processed_w.max(processed_h) > 0 => {
                sw.max(sh) as f64 / processed_w.max(processed_h) as f64
            }
            _ => decode_scale,
        };

        let mut filters: Vec<String> = Vec::new();
        if frame_skip > 1 {
            filters.push(format!("select=not(mod(n\\,{frame_skip}))"));
        }
        if decode_scale != 1.0 {
            filters.push(format!("scale={processed_w}:{processed_h}"));
        }
        filters.extend(probe.hdr_to_bt709.clone());
        filters.push("showinfo".into());

        let mut command = Command::new(ffmpeg);
        // Console hiding only: the stream is read long after this call, and
        // Linux ties `tie_to_host`'s death signal to the spawning thread.
        crate::utils::process::hide_console(&mut command);
        let mut child = command
            .arg("-hide_banner")
            .arg("-nostats")
            // showinfo logs at info level; the stderr thread filters the rest.
            .args(["-v", "info"])
            .arg("-i")
            .arg(video_path)
            .args(["-an", "-sn", "-dn"])
            .args(["-vf", &filters.join(",")])
            .args(["-fps_mode", "passthrough"])
            .args(["-f", "rawvideo", "-pix_fmt", "bgr24", "-"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| InferenceError::Video(format!("failed to spawn ffmpeg stream: {e}")))?;

        let stdout = child
            .stdout
            .take()
            .expect("stdout is piped by construction");
        let stderr = child
            .stderr
            .take()
            .expect("stderr is piped by construction");

        // Drain stderr on a thread: forward each showinfo pts_time, discard
        // the rest (an undrained pipe would deadlock ffmpeg at ~64 KB).
        let (pts_tx, pts_rx) = mpsc::channel::<f64>();
        let stderr_tail = Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_TAIL_LINES)));
        let stderr_tail_for_thread = Arc::clone(&stderr_tail);
        let stderr_thread = std::thread::spawn(move || {
            let pts_re = regex::Regex::new(r"pts_time:([0-9.eE+-]+)").expect("static regex");
            for line in BufReader::new(stderr).lines() {
                let Ok(line) = line else { break };
                if let Some(c) = line
                    .contains("showinfo")
                    .then(|| pts_re.captures(&line))
                    .flatten()
                {
                    if let Ok(pts) = c[1].parse::<f64>() {
                        if pts_tx.send(pts).is_err() {
                            break; // receiver gone — stream dropped
                        }
                    }
                    continue;
                }
                let diagnostic = line.trim();
                if diagnostic.is_empty() {
                    continue;
                }
                if let Ok(mut tail) = stderr_tail_for_thread.lock() {
                    if tail.len() == STDERR_TAIL_LINES {
                        tail.pop_front();
                    }
                    tail.push_back(diagnostic.chars().take(500).collect());
                }
            }
        });

        Ok(Self {
            child,
            stdout,
            pts_rx,
            stderr_tail,
            stderr_thread: Some(stderr_thread),
            finished: false,
            pts_fallback: false,
            probe,
            processed_w,
            processed_h,
            scale,
            frame_skip,
            index: 0,
        })
    }

    pub fn probe(&self) -> &VideoProbe {
        &self.probe
    }

    /// Best-effort count of frames this stream will yield, for progress UI.
    /// 0 when unknown.
    pub fn total_frames_estimate(&self) -> u64 {
        if self.probe.fps <= 0.0 || self.probe.duration_s <= 0.0 {
            return 0;
        }
        ((self.probe.duration_s * self.probe.fps) / self.frame_skip as f64) as u64
    }

    fn next_ts_ms(&mut self) -> i64 {
        if !self.pts_fallback {
            match self.pts_rx.recv_timeout(Duration::from_secs(2)) {
                Ok(pts_s) => return (pts_s * 1000.0).round() as i64,
                Err(_) => {
                    log::warn!(
                        "FrameStream: no showinfo pts (ffmpeg build?); falling back to constant-fps timestamps"
                    );
                    self.pts_fallback = true;
                }
            }
        }
        let fps = if self.probe.fps > 0.0 {
            self.probe.fps
        } else {
            25.0
        };
        ((self.index * self.frame_skip as u64) as f64 / fps * 1000.0).round() as i64
    }

    fn finish_at_eof(&mut self, partial_bytes: usize) -> InferenceResult<()> {
        let status = self
            .child
            .wait()
            .map_err(|e| InferenceError::Video(format!("failed to reap ffmpeg stream: {e}")))?;
        self.finished = true;
        self.join_stderr_thread();
        let detail = self
            .stderr_tail
            .lock()
            .map(|tail| tail.iter().cloned().collect::<Vec<_>>().join(" | "))
            .unwrap_or_default();
        if let Some(message) = stream_end_error(status.success(), partial_bytes, &detail) {
            return Err(InferenceError::Video(message));
        }
        Ok(())
    }

    fn join_stderr_thread(&mut self) {
        if let Some(thread) = self.stderr_thread.take() {
            let _ = thread.join();
        }
    }
}

fn stream_end_error(success: bool, partial_bytes: usize, detail: &str) -> Option<String> {
    let detail = if detail.is_empty() {
        "<no diagnostic output>"
    } else {
        detail
    };
    if !success {
        return Some(format!("ffmpeg stream exited before completion: {detail}"));
    }
    (partial_bytes > 0).then(|| {
        format!("ffmpeg stream ended with a partial raw frame ({partial_bytes} bytes): {detail}")
    })
}

impl Iterator for FrameStream {
    type Item = InferenceResult<StreamFrame>;

    fn next(&mut self) -> Option<Self::Item> {
        let frame_bytes = self.processed_w * self.processed_h * 3;
        let mut buffer = vec![0u8; frame_bytes];
        let mut bytes_read = 0usize;
        while bytes_read < frame_bytes {
            match self.stdout.read(&mut buffer[bytes_read..]) {
                Ok(0) => {
                    return match self.finish_at_eof(bytes_read) {
                        Ok(()) => None,
                        Err(error) => Some(Err(error)),
                    };
                }
                Ok(read) => bytes_read += read,
                Err(error) => {
                    return Some(Err(InferenceError::Video(format!(
                        "frame read failed after {bytes_read} bytes: {error}"
                    ))));
                }
            }
        }
        let image = match BgrFrame::new(self.processed_w, self.processed_h, buffer) {
            Ok(f) => f,
            Err(e) => return Some(Err(InferenceError::Video(e))),
        };
        let ts_ms = self.next_ts_ms();
        let frame = StreamFrame {
            index: self.index,
            ts_ms,
            image,
            scale: self.scale,
        };
        self.index += 1;
        Some(Ok(frame))
    }
}

impl Drop for FrameStream {
    fn drop(&mut self) {
        // Cancellation path: the consumer just drops the stream mid-iteration.
        if !self.finished {
            let _ = self.child.kill();
            let _ = self.child.wait();
            self.finished = true;
        }
        self.join_stderr_thread();
    }
}

/// A small HDR clip of known colours, for the tests of everything that cuts, copies, exports or
/// decodes one.
#[cfg(test)]
pub(crate) mod hdr_clip {
    use super::*;

    /// Its four columns after the conversion: normal white, a red shirt, grass, a floodlight.
    pub(crate) const COLOURS: [[u8; 3]; 4] = [
        [172, 172, 172],
        [148, 49, 44],
        [61, 92, 51],
        [254, 254, 254],
    ];

    /// The FFmpeg of the tests, or None if it is older than version 8, as on some Linux systems.
    /// The one we ship must not be.
    pub(crate) fn ffmpeg() -> Option<std::path::PathBuf> {
        let ffmpeg = crate::commands::video::get_ffmpeg_path().ok()?;
        let help = Command::new(&ffmpeg)
            .args(["-hide_banner", "-h", "filter=scale"])
            .output()
            .ok()?;
        let converts = String::from_utf8_lossy(&help.stdout).contains("out_transfer");
        assert!(converts || std::env::var_os("DATABALLPRO_FFMPEG").is_none());
        converts.then_some(ffmpeg)
    }

    /// Five pictures at 25 a second, coded as HLG in 8 bits, as earlier versions cut them.
    pub(crate) fn make(ffmpeg: &Path, path: &Path, size: &str) {
        let columns = |codes: [u8; 4]| {
            let [a, b, c, d] = codes;
            format!("'if(lt(X,W/4),{a},if(lt(X,W/2),{b},if(lt(X,W*3/4),{c},{d})))'")
        };
        let run = Command::new(ffmpeg)
            .args(["-v", "error", "-y", "-f", "lavfi", "-i"])
            .arg("color=gray:s=64x36:r=25:d=0.2")
            .arg("-vf")
            .arg(format!(
                "format=yuv420p,geq=lum={}:cb={}:cr={},scale=s={size}:flags=neighbor,\
                 setparams=colorspace=bt2020nc:color_primaries=bt2020:color_trc=arib-std-b67",
                columns([180, 86, 91, 235]),
                columns([128, 111, 112, 128]),
                columns([128, 165, 120, 128]),
            ))
            .args(["-c:v", "libx264", "-qp", "0"])
            .arg(path)
            .output()
            .unwrap();
        assert!(run.status.success(), "{run:?}");
    }

    /// Whether `picture`, in RGB, has the colours of the clip in its lower half.
    pub(crate) fn assert_colours(picture: &[u8], width: usize, height: usize) {
        for (column, colour) in COLOURS.iter().enumerate() {
            let at = (height * 3 / 4 * width + width * (2 * column + 1) / 8) * 3;
            let shown = &picture[at..at + 3];
            assert!(
                shown.iter().zip(colour).all(|(a, b)| a.abs_diff(*b) <= 4),
                "column {column} is {shown:?} and not {colour:?}"
            );
        }
    }

    /// Whether the file is normal video and has the colours of the clip.
    pub(crate) fn assert_converted(ffmpeg: &Path, path: &Path) {
        let probe = probe(ffmpeg, path).unwrap();
        assert_eq!(probe.hdr_to_bt709, None);
        let run = Command::new(ffmpeg)
            .args(["-v", "error", "-i"])
            .arg(path)
            .args(["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
            .output()
            .unwrap();
        assert_colours(&run.stdout, probe.width, probe.height);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The decode path and `commands::proxy` must agree on where a proxy
    /// lives and when it counts as fresh. They had separate copies of both,
    /// and a divergence has no error path: the pipeline just decodes the 4K
    /// original instead, which looks like slowness rather than a bug.
    #[test]
    fn the_decode_path_looks_where_the_proxy_writer_writes() {
        let clip = Path::new("/proj/clips/In-Possession_1.mp4");
        let project_dir = clip.parent().and_then(|c| c.parent()).expect("project dir");

        let proxy = crate::commands::proxy::proxy_path_for(project_dir, clip);
        assert_eq!(proxy.parent(), Some(Path::new("/proj/proxies")));
    }

    #[test]
    fn a_clip_with_no_proxy_decodes_the_original() {
        let dir = tempfile::tempdir().expect("tempdir");
        let clips = dir.path().join("clips");
        std::fs::create_dir_all(&clips).expect("clips dir");
        let clip = clips.join("match.mp4");
        std::fs::write(&clip, b"not really a video").expect("write clip");

        // No ffmpeg probe will succeed on this, so the source dims are unknown
        // and the original is used — the same answer a missing proxy gives.
        let (source, dims) =
            resolve_decode_source(Path::new("/nonexistent/ffmpeg"), dir.path(), &clip);
        assert_eq!(source, clip);
        assert_eq!(dims, None);
    }

    /// The editor builds a clip's proxy under the project it has open, wherever
    /// the clip itself lives — a custom clips folder included.
    #[test]
    fn a_clip_outside_the_projects_clips_folder_still_decodes_its_proxy() {
        let Ok(ffmpeg) = crate::commands::video::get_ffmpeg_path() else {
            return;
        };
        let dir = tempfile::tempdir().expect("tempdir");
        let elsewhere = dir.path().join("camera-a");
        let project = dir.path().join("project");
        std::fs::create_dir_all(&elsewhere).expect("clip dir");
        std::fs::create_dir_all(project.join("proxies")).expect("proxies dir");
        let clip = elsewhere.join("match.mp4");
        let made = Command::new(&ffmpeg)
            .args(["-v", "error", "-y", "-f", "lavfi", "-i"])
            .arg("testsrc2=size=320x180:rate=25:duration=0.2")
            .args(["-c:v", "libx264", "-pix_fmt", "yuv420p"])
            .arg(&clip)
            .status();
        if !made.is_ok_and(|status| status.success()) {
            return;
        }
        let proxy = crate::commands::proxy::proxy_path_for(&project, &clip);
        std::fs::copy(&clip, &proxy).expect("proxy");

        let (source, dims) = resolve_decode_source(&ffmpeg, &project, &clip);
        assert_eq!(source, proxy);
        assert_eq!(dims, Some((320, 180)));
        let other = dir.path().join("camera-b/match.mp4");
        std::fs::create_dir_all(other.parent().unwrap()).unwrap();
        std::fs::copy(&clip, &other).unwrap();
        // Make the first proxy recent enough to pass either mtime check.
        std::fs::copy(&clip, &proxy).unwrap();
        assert_eq!(resolve_decode_source(&ffmpeg, &project, &other).0, other);
        let other_proxy = crate::commands::proxy::proxy_path_for(&project, &other);
        std::fs::copy(&other, &other_proxy).unwrap();
        assert_eq!(
            resolve_decode_source(&ffmpeg, &project, &other).0,
            other_proxy
        );
        assert_eq!(resolve_decode_source(&ffmpeg, &project, &clip).0, proxy);
    }

    const TYPICAL_STDERR: &str = "\
Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'match.mp4':
  Duration: 00:45:02.12, start: 0.000000, bitrate: 8000 kb/s
  Stream #0:0(und): Video: h264 (High) (avc1 / 0x31637661), yuv420p, 1920x1080 [SAR 1:1 DAR 16:9], 7800 kb/s, 25 fps, 25 tbr, 90k tbn (default)
  Stream #0:1(und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 192 kb/s (default)";

    #[test]
    fn parses_dimensions_fps_duration_from_typical_ffmpeg_stderr() {
        let p = parse_probe(TYPICAL_STDERR).unwrap();
        assert_eq!((p.width, p.height), (1920, 1080));
        assert!((p.fps - 25.0).abs() < 1e-9);
        assert!((p.duration_s - (45.0 * 60.0 + 2.12)).abs() < 1e-6);
    }

    #[test]
    fn ignores_audio_lines_and_small_matches() {
        let stderr = "Stream #0:1: Audio: aac, 48000 Hz\nStream #0:0: Video: hevc (hvc1 / 0x31637668), yuv420p(tv), 3840x2160, 29.97 fps";
        let p = parse_probe(stderr).unwrap();
        assert_eq!((p.width, p.height), (3840, 2160));
        assert!((p.fps - 29.97).abs() < 1e-9);
        assert_eq!(p.duration_s, 0.0);
    }

    #[test]
    fn a_clip_filmed_upright_has_the_size_it_is_shown_in() {
        let ffmpeg = crate::commands::video::get_ffmpeg_path().expect("ffmpeg is required");
        let dir = tempfile::tempdir().expect("tempdir");
        let run = |args: &str| {
            let done = Command::new(&ffmpeg)
                .args(["-v", "error", "-y"])
                .args(args.split(' '))
                .current_dir(dir.path())
                .status();
            assert!(done.is_ok_and(|status| status.success()), "{args}");
        };
        run("-f lavfi -i testsrc2=size=320x180:rate=25:duration=0.2 -c:v libx264 lying.mp4");
        for (degrees, size) in [
            (0, (320, 180)),
            (90, (180, 320)),
            (-90, (180, 320)),
            (180, (320, 180)),
        ] {
            run(&format!(
                "-display_rotation {degrees} -i lying.mp4 -c copy turned.mp4"
            ));
            let probe = probe(&ffmpeg, &dir.path().join("turned.mp4")).expect("clip probes");
            assert_eq!((probe.width, probe.height), size, "{degrees} degrees");
        }
    }

    #[test]
    fn the_tag_tells_hdr_from_normal_video() {
        let conversion = |colours: &str| {
            let line = format!("Stream #0:0: Video: hevc (Main 10), {colours}, 1920x1080, 30 fps");
            parse_probe(&line).unwrap().hdr_to_bt709
        };
        for (colours, read_as) in [
            (
                "yuv420p10le(tv, bt2020nc/bt2020/smpte2084, progressive)",
                "setparams=colorspace=bt2020nc:color_primaries=bt2020:color_trc=smpte2084,",
            ),
            (
                "yuv420p10le(tv, bt2020nc/smpte432/arib-std-b67)",
                "setparams=colorspace=bt2020nc:color_primaries=smpte432:color_trc=arib-std-b67,",
            ),
            // Cut by an earlier version.
            (
                "yuv420p(tv, unknown/unknown/arib-std-b67, progressive)",
                "setparams=colorspace=bt2020nc:color_primaries=bt2020:color_trc=arib-std-b67,",
            ),
        ] {
            let filter = conversion(colours).expect(colours);
            assert!(filter.starts_with(read_as), "{colours}: {filter}");
        }
        for colours in [
            "yuv420p",
            "yuv420p(tv, bt709, progressive)",
            "yuv420p(tv, bt470bg/unknown/unknown)",
            "yuv420p10le(tv)",
            "yuv420p10le(tv, bt2020nc/bt2020/bt2020-10, progressive)",
        ] {
            assert_eq!(conversion(colours), None, "{colours}");
        }
    }

    #[test]
    fn an_hdr_clip_is_decoded_as_normal_video() {
        let Some(ffmpeg) = hdr_clip::ffmpeg() else {
            return;
        };
        let dir = tempfile::tempdir().expect("tempdir");
        let clip = dir.path().join("clip.mp4");
        hdr_clip::make(&ffmpeg, &clip, "640x360");
        // The same with the tags in the container only.
        let untagged = dir.path().join("untagged.mp4");
        let copied = Command::new(&ffmpeg)
            .args(["-v", "error", "-i"])
            .arg(&clip)
            .args(["-c", "copy", "-bsf:v"])
            .arg(
                "h264_metadata=colour_primaries=2:transfer_characteristics=2:matrix_coefficients=2",
            )
            .arg(&untagged)
            .status();
        assert!(copied.is_ok_and(|status| status.success()));

        for clip in [clip, untagged] {
            for target_max_dim in [DEFAULT_TARGET_MAX_DIM, 400] {
                let mut stream =
                    FrameStream::open(&ffmpeg, &clip, 1, target_max_dim, None).expect("opens");
                let frame = stream.next().expect("a picture").expect("decodes").image;
                let rgb: Vec<u8> = frame
                    .data
                    .chunks_exact(3)
                    .flat_map(|bgr| [bgr[2], bgr[1], bgr[0]])
                    .collect();
                hdr_clip::assert_colours(&rgb, frame.width, frame.height);
                assert_eq!(stream.count(), 4);
            }
        }
    }

    #[test]
    fn a_missing_duration_parses_as_unknown() {
        let stderr = "\
Input #0, matroska,webm, from 'recording.webm':
  Duration: N/A, start: 0.000000, bitrate: N/A
  Stream #0:0: Video: vp8, yuv420p(tv, progressive), 64x64, SAR 1:1 DAR 1:1, 25 fps, 25 tbr, 1k tbn";
        let p = parse_probe(stderr).unwrap();
        assert_eq!((p.width, p.height), (64, 64));
        assert!((p.fps - 25.0).abs() < 1e-9);
        assert_eq!(p.duration_s, 0.0);
    }

    /// The stream is read until ffmpeg closes the pipe, never until an
    /// expected frame count. A browser-recorded WebM has no duration, so the
    /// estimate is "unknown" (0) — and every frame must still arrive.
    #[test]
    fn a_stream_with_no_duration_is_read_to_its_real_end() {
        let ffmpeg = crate::commands::video::get_ffmpeg_path().expect("ffmpeg is required");
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join("frame_index")
            .join("no-duration.webm");
        let stream = FrameStream::open(&ffmpeg, &fixture, 1, DEFAULT_TARGET_MAX_DIM, None)
            .expect("fixture opens");
        assert_eq!(stream.total_frames_estimate(), 0);

        let frames: Vec<StreamFrame> = stream
            .collect::<InferenceResult<_>>()
            .expect("every frame decodes");
        assert_eq!(frames.len(), 8);
        assert_eq!(frames.last().map(|f| f.ts_ms), Some(280));
    }

    #[test]
    fn returns_none_without_video_stream() {
        assert!(parse_probe("Stream #0:0: Audio: mp3").is_none());
        assert!(parse_probe("").is_none());
    }

    #[test]
    fn stream_end_distinguishes_clean_eof_from_decoder_failure() {
        assert_eq!(stream_end_error(true, 0, ""), None);
        assert_eq!(
            stream_end_error(false, 0, "corrupt packet").as_deref(),
            Some("ffmpeg stream exited before completion: corrupt packet")
        );
        assert!(stream_end_error(true, 17, "").is_some());
    }

    /// The source-override scale must map processed (proxy) pixels back to the
    /// ORIGINAL source resolution, so downstream boxes/corners stay in source
    /// space regardless of which file was decoded. This mirrors the
    /// computation in `FrameStream::open` (kept in sync deliberately).
    fn scale_for(
        decoded: (usize, usize),
        target_max_dim: usize,
        source_override: Option<(usize, usize)>,
    ) -> f64 {
        let long_axis = decoded.0.max(decoded.1);
        let decode_scale = if long_axis > target_max_dim {
            long_axis as f64 / target_max_dim as f64
        } else {
            1.0
        };
        let processed_w = (decoded.0 as f64 / decode_scale).round() as usize;
        let processed_h = (decoded.1 as f64 / decode_scale).round() as usize;
        match source_override {
            Some((sw, sh)) if sw > 0 && sh > 0 && processed_w.max(processed_h) > 0 => {
                sw.max(sh) as f64 / processed_w.max(processed_h) as f64
            }
            _ => decode_scale,
        }
    }

    #[test]
    fn proxy_decode_scale_recovers_source_pixels() {
        // Decoding a 1920×1080 proxy of a 3840×2160 source: outputs must scale
        // back to 4K (×2), same as decoding the 4K source directly.
        let via_proxy = scale_for((1920, 1080), 1920, Some((3840, 2160)));
        let via_source = scale_for((3840, 2160), 1920, None);
        assert!((via_proxy - 2.0).abs() < 1e-9, "proxy scale {via_proxy}");
        assert!((via_source - 2.0).abs() < 1e-9, "source scale {via_source}");
    }

    #[test]
    fn no_override_keeps_legacy_scale() {
        // 1080p source, no proxy: scale is identity (unchanged behavior).
        assert!((scale_for((1920, 1080), 1920, None) - 1.0).abs() < 1e-9);
        // A degenerate override is ignored (falls back to decode scale).
        assert!((scale_for((1920, 1080), 1920, Some((0, 0))) - 1.0).abs() < 1e-9);
    }

    #[test]
    fn proxy_decode_scale_handles_1440p_source() {
        // 2560×1440 source → proxy capped at 1920×1080; ×(2560/1920).
        let s = scale_for((1920, 1080), 1920, Some((2560, 1440)));
        assert!((s - 2560.0 / 1920.0).abs() < 1e-9, "{s}");
    }
}
