//! Burn-in VFX export: a clip with its drawings, as one MP4.
//!
//! The page draws one transparent PNG per picture of the result, at the clip's own size and
//! rate, and pushes them one by one. A single FFmpeg lays them over the clip. A push returns
//! once FFmpeg has taken the drawing, so nothing piles up, however long the clip is.
//!
//! Freeze frames are made in the same run: whatever follows the frozen picture comes later by
//! the length of the freeze, and that picture is repeated in the gap.

use crate::commands::blocking;
use crate::commands::ffmpeg_encoder::{
    offline_encoder_candidates, EncoderCandidate, OfflineEncodeJob, MARK_AS_BT709,
};
use crate::commands::video::get_ffmpeg_path;
use crate::error::{AppError, AppResult};
use crate::inference::video::parse_probe;
use crate::utils::path::{validate_parent_path, validate_path};
use crate::utils::process::{spawn_tied, tied_command};
use serde::Serialize;
use specta::specta;
use specta::Type;
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, ChildStdin, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Window};

const MAX_BATCH_FRAMES: usize = 1;
const MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;
const MAX_BATCH_BYTES: usize = 64 * 1024 * 1024;
const MAX_EXPORT_DURATION_SEC: f64 = 6.0 * 60.0 * 60.0;
const MAX_EXPORT_FRAMES: f64 = 1_000_000.0;
const MIN_EXPORT_FREE_BYTES: u64 = 1024 * 1024 * 1024;
const ENCODER_PROBE_TIMEOUT: Duration = Duration::from_secs(10);
const KEPT_STDERR_LINES: usize = 8;

#[derive(Debug, Clone, Copy, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum BurnInQualityPreset {
    Fast,
    Balanced,
    HighQuality,
}

impl BurnInQualityPreset {
    fn encoder_job(self) -> OfflineEncodeJob {
        match self {
            Self::Fast => OfflineEncodeJob::BurnInFast,
            Self::Balanced => OfflineEncodeJob::BurnInBalanced,
            Self::HighQuality => OfflineEncodeJob::BurnInHighQuality,
        }
    }
}

/// One freeze-frame hold on the presentation timeline. Times are source ms
/// (frontend snaps `source_ms` to a frame PTS via the frame index).
#[derive(Debug, Clone, Copy, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BurnInHold {
    pub source_ms: f64,
    pub hold_duration_ms: f64,
}

#[derive(Debug, Clone, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BurnInExportRequest {
    input_path: String,
    output_path: String,
    fps: f64,
    duration_sec: f64,
    quality: BurnInQualityPreset,
    export_id: String,
    #[serde(default)]
    holds: Vec<BurnInHold>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BurnInSessionInfo {
    export_id: String,
    expected_frame_count: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BurnInProgressPayload {
    export_id: String,
    phase: &'static str,
    progress: f64,
}

/// Told how much of the export FFmpeg has done, in percent.
type Progress = Arc<dyn Fn(f64) + Send + Sync>;

fn progress_events(app: &AppHandle, export_id: &str) -> Progress {
    let app = app.clone();
    let export_id = export_id.to_string();
    Arc::new(move |progress| {
        let payload = BurnInProgressPayload {
            export_id: export_id.clone(),
            phase: "ffmpeg",
            progress: progress.clamp(0.0, 100.0),
        };
        if let Err(error) = app.emit("burn-in-export-progress", payload) {
            log::warn!("Failed to emit burn-in progress event: {error}");
        }
    })
}

/// A panic elsewhere must not keep an export from being ended.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn cancelled_error() -> AppError {
    AppError::Internal("Burn-in export was cancelled".into())
}

// ─── What FFmpeg is asked to do ────────────────────────────────────────────

/// How many pictures last `seconds`. Less than a thousandth of a picture is a rounding error.
fn frames_in(seconds: f64, fps: f64) -> f64 {
    (seconds * fps - 0.001).ceil()
}

/// The valid holds as (source seconds, pictures).
fn freezes(holds: &[BurnInHold], duration_sec: f64, fps: f64) -> Vec<(f64, f64)> {
    holds
        .iter()
        .filter(|hold| {
            hold.source_ms.is_finite()
                && (0.0..=duration_sec * 1000.0).contains(&hold.source_ms)
                && hold.hold_duration_ms.is_finite()
                && hold.hold_duration_ms > 0.0
        })
        .map(|hold| {
            (
                hold.source_ms / 1000.0,
                (hold.hold_duration_ms / 1000.0 * fps).round(),
            )
        })
        .collect()
}

/// The time stamp of a picture or a sound, moved back by all the freezes before it.
///
/// A hold's time is that of its frozen picture, rounded to a millisecond, so the picture
/// itself stays where it is. FFmpeg cuts time stamps to whole units, hence the `round`.
fn delayed_by(freezes: &[(f64, f64)], fps: f64) -> String {
    let frames = freezes
        .iter()
        .map(|(at_sec, frames)| format!("gt(T,{:.3})*{frames}", at_sec + 0.001))
        .collect::<Vec<_>>()
        .join("+");
    format!("'PTS+round(({frames})/({fps}*TB))'")
}

/// Clip and drawings on the same grid of pictures, so that every drawing lies on the picture
/// it was made for. `tpad` holds the last picture for as long as drawings arrive, which freezes
/// it, and covers clips whose sound is longer than their picture; the drawings end the export.
///
/// `colours` settles how the clip's colours are to be read. It comes first: the drawings are laid
/// on normal video, and a frozen picture is converted once.
fn picture_graph(fps: f64, freezes: &[(f64, f64)], colours: Option<String>) -> String {
    let mut clip = Vec::from_iter(colours);
    if !freezes.is_empty() {
        clip.push(format!("setpts={}", delayed_by(freezes, fps)));
    }
    clip.push(format!("fps={fps}:start_time=0"));
    clip.push("tpad=stop=-1:stop_mode=clone".to_string());
    format!(
        "[0:v]{}[clip];[clip][1:v]overlay=shortest=1:format=auto",
        clip.join(",")
    )
}

/// The clip's sound with silence during the freezes.
fn sound_graph(fps: f64, freezes: &[(f64, f64)]) -> String {
    format!(
        "[0:a]asetpts={},aresample=async=1:first_pts=0",
        delayed_by(freezes, fps)
    )
}

/// What `ffmpeg -i` prints about a file.
fn describe(ffmpeg: &Path, path: &Path) -> AppResult<String> {
    let output = tied_command(ffmpeg)
        .args(["-hide_banner", "-i"])
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|error| AppError::Internal(format!("Failed to execute ffmpeg: {error}")))?;
    Ok(String::from_utf8_lossy(&output.stderr).to_string())
}

#[derive(Debug, PartialEq)]
enum Sound {
    Copy,
    Aac,
    Freeze(String),
}

fn plan_sound(description: &str, fps: f64, freezes: &[(f64, f64)]) -> Sound {
    // FFmpeg automatically selects a stream. Only request copy if every
    // possible choice is known to mux into MP4 on the release runtime.
    for line in description
        .lines()
        .filter(|line| line.trim_start().starts_with("Stream #"))
    {
        let Some((_, audio)) = line.split_once("Audio:") else {
            continue;
        };
        if !freezes.is_empty() {
            return Sound::Freeze(sound_graph(fps, freezes));
        }
        let codec = audio
            .split_whitespace()
            .next()
            .unwrap_or("")
            .trim_end_matches(',');
        if !matches!(
            codec,
            "aac"
                | "mp3"
                | "alac"
                | "flac"
                | "ac3"
                | "eac3"
                | "opus"
                | "pcm_s16le"
                | "pcm_s24le"
                | "pcm_s32le"
                | "pcm_f32le"
                | "pcm_f64le"
        ) {
            return Sound::Aac;
        }
    }
    Sound::Copy
}

/// Whether the clip is HD and does not say how its colours are coded, as in
/// `yuv420p(progressive), 1920x1080`. With a tag it reads `yuv420p(tv, bt709, progressive)`.
fn is_untagged_hd(description: &str) -> bool {
    const MATRICES: [&str; 7] = [
        "bt709",
        "bt470bg",
        "smpte170m",
        "smpte240m",
        "fcc",
        "bt2020nc",
        "bt2020c",
    ];
    let stream = regex::Regex::new(
        r"Stream #.*Video:.*, (?:yuvj?|nv|p0)\w+(?:\(([^)]*))?.* (\d{2,5})x(\d{2,5})",
    )
    .expect("static regex");
    let Some(found) = stream.captures(description) else {
        return false;
    };
    let size = |group: usize| found[group].parse::<u32>().unwrap_or(0);
    let tags = found.get(1).map_or("", |tags| tags.as_str());
    let tagged = tags.split(", ").any(|tag| {
        tag.split('/')
            .next()
            .is_some_and(|matrix| MATRICES.contains(&matrix))
    });
    !tagged && (size(2) >= 1280 || size(3) >= 720)
}

fn check_export_disk_space(clip: &Path, output: &Path, lengthened_by: f64) -> AppResult<()> {
    let clip_bytes = std::fs::metadata(clip).map(|m| m.len()).unwrap_or(0);
    let estimated = (clip_bytes as f64 * lengthened_by * 1.25).ceil() as u64;
    let required = estimated.max(MIN_EXPORT_FREE_BYTES);
    let folder = output.parent().unwrap_or_else(|| Path::new("."));
    let available = crate::utils::disk::available_bytes(folder);
    if available < required {
        return Err(AppError::Validation(format!(
            "Not enough disk space for burn-in export on {}: {:.1} GB available, approximately {:.1} GB required",
            folder.display(),
            available as f64 / 1_073_741_824.0,
            required as f64 / 1_073_741_824.0
        )));
    }
    Ok(())
}

/// One export as FFmpeg is asked for it, settled before the first drawing arrives.
struct BurnInJob {
    ffmpeg: PathBuf,
    clip: PathBuf,
    output: PathBuf,
    /// Where FFmpeg writes. It lies beside `output`, which only a finished export replaces.
    partial: PathBuf,
    fps: f64,
    picture: String,
    sound: Sound,
    frame_count: u32,
    presentation_sec: f64,
    candidates: Vec<EncoderCandidate>,
}

impl BurnInJob {
    fn plan(
        request: &BurnInExportRequest,
        ffmpeg: PathBuf,
        candidates: Vec<EncoderCandidate>,
    ) -> AppResult<Self> {
        let (fps, duration_sec) = (request.fps, request.duration_sec);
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
        uuid::Uuid::parse_str(&request.export_id)
            .map_err(|_| AppError::Validation("Burn-in export id must be a UUID".into()))?;

        let freezes = freezes(&request.holds, duration_sec, fps);
        let frozen: f64 = freezes.iter().map(|(_, frames)| frames).sum();
        let frame_count = frames_in(duration_sec, fps).max(1.0) + frozen;
        let presentation_sec = duration_sec + frozen / fps;
        if presentation_sec > MAX_EXPORT_DURATION_SEC || frame_count > MAX_EXPORT_FRAMES {
            return Err(AppError::Validation(format!(
                "Burn-in export exceeds the limit of {:.0} hours or {MAX_EXPORT_FRAMES} frames",
                MAX_EXPORT_DURATION_SEC / 3600.0
            )));
        }

        let clip = validate_path(&request.input_path)?;
        let output = validate_parent_path(&request.output_path)?;
        if output.canonicalize().is_ok_and(|path| path == clip) {
            return Err(AppError::Validation(
                "Burn-in export cannot replace the original clip".into(),
            ));
        }
        let file_name = output
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| AppError::Validation("Burn-in output filename is invalid".into()))?;
        let partial =
            output.with_file_name(format!(".{file_name}.{}.partial.mp4", request.export_id));
        check_export_disk_space(&clip, &output, presentation_sec / duration_sec)?;

        let description = describe(&ffmpeg, &clip)?;
        let colours = parse_probe(&description)
            .and_then(|clip| clip.hdr_to_bt709)
            .or_else(|| is_untagged_hd(&description).then(|| MARK_AS_BT709.to_string()));
        Ok(Self {
            picture: picture_graph(fps, &freezes, colours),
            sound: plan_sound(&description, fps, &freezes),
            ffmpeg,
            clip,
            output,
            partial,
            fps,
            frame_count: frame_count as u32,
            presentation_sec,
            candidates,
        })
    }

    /// Reads the clip and the piped drawings, and encodes what `graph` makes of them.
    fn args(&self, graph: &str, candidate: &EncoderCandidate) -> Vec<String> {
        let clip = self.clip.to_string_lossy();
        let fps = self.fps.to_string();
        let mut args = Vec::new();
        args.extend(["-y", "-nostats", "-loglevel", "error", "-i", &clip].map(String::from));
        args.extend(["-f", "image2pipe", "-framerate", &fps, "-i", "pipe:0"].map(String::from));
        args.extend(["-filter_complex", graph].map(String::from));
        args.extend(candidate.args.iter().cloned());
        args.extend(["-pix_fmt", "yuv420p"].map(String::from));
        args
    }

    fn export_args(&self, candidate: &EncoderCandidate) -> Vec<String> {
        let mut args = match &self.sound {
            Sound::Freeze(sound) => self.args(&format!("{};{sound}", self.picture), candidate),
            Sound::Copy | Sound::Aac => self.args(&self.picture, candidate),
        };
        match &self.sound {
            Sound::Freeze(_) => {
                args.extend(["-c:a", "aac", "-ar", "48000", "-ac", "2"].map(String::from))
            }
            Sound::Aac => args.extend(["-c:a", "aac"].map(String::from)),
            Sound::Copy => args.extend(["-c:a", "copy"].map(String::from)),
        }
        args.extend(
            [
                "-map_metadata",
                "0",
                "-movflags",
                "+faststart",
                "-progress",
                "pipe:1",
            ]
            .map(String::from),
        );
        args.push(self.partial.to_string_lossy().to_string());
        args
    }

    /// Encodes one picture with `candidate`. FFmpeg also lists encoders whose driver or
    /// graphics card is missing here, and only a real picture shows that.
    fn try_encoder(
        &self,
        candidate: &EncoderCandidate,
        first: &[u8],
        cancelled: &AtomicBool,
    ) -> AppResult<()> {
        let mut args = self.args(&self.picture, candidate);
        args.extend(["-frames:v", "1", "-an", "-f", "null", "-"].map(String::from));
        let mut child = tied_command(&self.ffmpeg)
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| AppError::Internal(format!("Failed to execute ffmpeg: {error}")))?;
        let last_lines = child.stderr.take().map(keep_last_lines);
        let input = child.stdin.take();
        let first = first.to_vec();
        // On a thread of its own: an encoder that hangs would not take it.
        let writer = thread::spawn(move || {
            input.map(|mut input| input.write_all(&first));
        });

        let deadline = Instant::now() + ENCODER_PROBE_TIMEOUT;
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break Ok(status),
                Ok(None) if cancelled.load(Ordering::Acquire) => break Err(cancelled_error()),
                Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
                Ok(None) => {
                    break Err(AppError::Internal(format!(
                        "no picture within {} seconds",
                        ENCODER_PROBE_TIMEOUT.as_secs()
                    )))
                }
                Err(error) => break Err(AppError::from(error)),
            }
        };
        if status.is_err() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let _ = writer.join();
        let last_lines = last_lines.and_then(|lines| lines.join().ok());
        let status = status?;
        if status.success() {
            return Ok(());
        }
        Err(failure(status, &last_lines.unwrap_or_default()))
    }

    fn start(&self, candidate: &EncoderCandidate, progress: Progress) -> AppResult<BurnInEncoder> {
        let mut command = Command::new(&self.ffmpeg);
        command
            .args(self.export_args(candidate))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // FFmpeg runs on after the push that starts it.
        let mut child = spawn_tied(command)
            .map_err(|error| AppError::Internal(format!("Failed to execute ffmpeg: {error}")))?;
        let presentation_us = self.presentation_sec * 1_000_000.0;
        let progress_reader = child.stdout.take().map(|stdout| {
            thread::spawn(move || {
                for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                    let written = line.strip_prefix("out_time_us=");
                    if let Some(us) = written.and_then(|us| us.parse::<f64>().ok()) {
                        progress(us / presentation_us * 100.0);
                    }
                }
            })
        });
        Ok(BurnInEncoder {
            input: child.stdin.take(),
            last_lines: child.stderr.take().map(keep_last_lines),
            progress_reader,
            child,
            next_frame: 0,
            name: candidate.name(),
            partial: self.partial.clone(),
        })
    }
}

fn keep_last_lines(mut stderr: ChildStderr) -> thread::JoinHandle<VecDeque<String>> {
    thread::spawn(move || {
        let mut lines = VecDeque::new();
        let mut reader = BufReader::new(&mut stderr);
        let mut line = Vec::new();
        while reader
            .read_until(b'\n', &mut line)
            .is_ok_and(|read| read > 0)
        {
            if lines.len() == KEPT_STDERR_LINES {
                lines.pop_front();
            }
            lines.push_back(String::from_utf8_lossy(&line).trim().to_string());
            line.clear();
        }
        lines
    })
}

/// Why FFmpeg failed, in its own words. It names the cause first, then what came of it.
fn failure(status: ExitStatus, last_lines: &VecDeque<String>) -> AppError {
    let reason = last_lines.front().cloned();
    AppError::Internal(format!(
        "FFmpeg failed: {}",
        reason.unwrap_or_else(|| status.to_string())
    ))
}

// ─── What the page sends ───────────────────────────────────────────────────

fn validate_overlay_batch(
    expected_frame: u32,
    expected_frame_count: u32,
    start_frame: u32,
    frames: &[Vec<u8>],
) -> AppResult<()> {
    if frames.is_empty() {
        return Err(AppError::Validation(
            "Burn-in overlay batch cannot be empty".into(),
        ));
    }
    if frames.len() > MAX_BATCH_FRAMES {
        return Err(AppError::Validation(format!(
            "Burn-in overlay batch exceeds {MAX_BATCH_FRAMES} frames"
        )));
    }
    if start_frame != expected_frame {
        return Err(AppError::Validation(format!(
            "Out-of-order burn-in frame batch: expected {expected_frame}, got {start_frame}"
        )));
    }
    let end_frame = start_frame
        .checked_add(frames.len() as u32)
        .ok_or_else(|| AppError::Validation("Burn-in frame index overflow".into()))?;
    if end_frame > expected_frame_count {
        return Err(AppError::Validation(format!(
            "Burn-in overlay batch ends at {end_frame}, beyond expected {expected_frame_count}"
        )));
    }

    let mut batch_bytes = 0usize;
    for frame in frames {
        if frame.len() > MAX_FRAME_BYTES {
            return Err(AppError::Validation(format!(
                "Burn-in overlay frame exceeds {MAX_FRAME_BYTES} bytes"
            )));
        }
        if !frame.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
            return Err(AppError::Validation(
                "Burn-in overlay frame is not a PNG".into(),
            ));
        }
        batch_bytes = batch_bytes
            .checked_add(frame.len())
            .ok_or_else(|| AppError::Validation("Burn-in batch size overflow".into()))?;
    }
    if batch_bytes > MAX_BATCH_BYTES {
        return Err(AppError::Validation(format!(
            "Burn-in overlay batch exceeds {MAX_BATCH_BYTES} bytes"
        )));
    }
    Ok(())
}

fn decode_base64_frame(encoded: &str) -> AppResult<Vec<u8>> {
    if encoded.len() > MAX_FRAME_BYTES.div_ceil(3) * 4 || encoded.len() % 4 != 0 {
        return Err(AppError::Validation(
            "Burn-in overlay frame has an invalid encoded size".into(),
        ));
    }
    fn value(byte: u8) -> Option<u8> {
        match byte {
            b'A'..=b'Z' => Some(byte - b'A'),
            b'a'..=b'z' => Some(byte - b'a' + 26),
            b'0'..=b'9' => Some(byte - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }

    let bytes = encoded.as_bytes();
    let mut decoded = Vec::with_capacity(encoded.len() / 4 * 3);
    for (chunk_index, chunk) in bytes.chunks_exact(4).enumerate() {
        let last = chunk_index + 1 == bytes.len() / 4;
        let padding = usize::from(chunk[3] == b'=') + usize::from(chunk[2] == b'=');
        if padding > 0 && !last || padding == 2 && chunk[3] != b'=' {
            return Err(AppError::Validation(
                "Burn-in overlay frame has invalid base64 padding".into(),
            ));
        }
        let a = value(chunk[0]).ok_or_else(|| {
            AppError::Validation("Burn-in overlay frame has invalid base64 data".into())
        })?;
        let b = value(chunk[1]).ok_or_else(|| {
            AppError::Validation("Burn-in overlay frame has invalid base64 data".into())
        })?;
        let c = if chunk[2] == b'=' {
            0
        } else {
            value(chunk[2]).ok_or_else(|| {
                AppError::Validation("Burn-in overlay frame has invalid base64 data".into())
            })?
        };
        let d = if chunk[3] == b'=' {
            0
        } else {
            value(chunk[3]).ok_or_else(|| {
                AppError::Validation("Burn-in overlay frame has invalid base64 data".into())
            })?
        };
        decoded.push((a << 2) | (b >> 4));
        if padding < 2 {
            decoded.push((b << 4) | (c >> 2));
        }
        if padding == 0 {
            decoded.push((c << 6) | d);
        }
    }
    if decoded.len() > MAX_FRAME_BYTES {
        return Err(AppError::Validation(format!(
            "Burn-in overlay frame exceeds {MAX_FRAME_BYTES} bytes"
        )));
    }
    Ok(decoded)
}

// ─── A running export ──────────────────────────────────────────────────────

/// FFmpeg while it takes drawings. Dropping it ends FFmpeg and deletes what it has written.
struct BurnInEncoder {
    child: Child,
    /// Out of here while a drawing is being written, see [`BurnInSession::push`].
    input: Option<ChildStdin>,
    last_lines: Option<thread::JoinHandle<VecDeque<String>>>,
    progress_reader: Option<thread::JoinHandle<()>>,
    next_frame: u32,
    name: &'static str,
    partial: PathBuf,
}

impl BurnInEncoder {
    /// How FFmpeg ended. It has to have exited already.
    fn result(&mut self) -> AppResult<()> {
        let status = self.child.wait().map_err(AppError::from)?;
        if let Some(reader) = self.progress_reader.take() {
            let _ = reader.join();
        }
        let last_lines = self.last_lines.take().and_then(|lines| lines.join().ok());
        let last_lines = last_lines.unwrap_or_default();
        if !last_lines.is_empty() {
            log::warn!("Burn-in FFmpeg said: {last_lines:?}");
        }
        if status.success() {
            return Ok(());
        }
        Err(failure(status, &last_lines))
    }
}

impl Drop for BurnInEncoder {
    fn drop(&mut self) {
        self.input.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Err(error) = std::fs::remove_file(&self.partial) {
            if error.kind() != std::io::ErrorKind::NotFound {
                log::warn!("Failed to remove partial burn-in output: {error}");
            }
        }
    }
}

struct BurnInSession {
    job: BurnInJob,
    owner_window_label: String,
    progress: Progress,
    cancelled: AtomicBool,
    /// None until the first drawing has chosen the encoder, and after the end.
    encoder: Mutex<Option<BurnInEncoder>>,
}

impl BurnInSession {
    fn new(job: BurnInJob, owner_window_label: String, progress: Progress) -> Self {
        Self {
            job,
            owner_window_label,
            progress,
            cancelled: AtomicBool::new(false),
            encoder: Mutex::new(None),
        }
    }

    /// Starts FFmpeg with the first encoder that works here. It is never changed afterwards,
    /// because the drawings are not kept and could not be sent again.
    fn start(&self, first: &[u8]) -> AppResult<BurnInEncoder> {
        let mut failures = Vec::new();
        for candidate in &self.job.candidates {
            let started = self
                .job
                .try_encoder(candidate, first, &self.cancelled)
                .and_then(|()| self.job.start(candidate, Arc::clone(&self.progress)));
            match started {
                Ok(encoder) => {
                    log::info!("Burn-in export uses {}", encoder.name);
                    return Ok(encoder);
                }
                Err(_) if self.cancelled.load(Ordering::Acquire) => return Err(cancelled_error()),
                Err(error) => {
                    log::warn!("Burn-in export cannot use {}: {error}", candidate.name());
                    failures.push(format!("{}: {error}", candidate.name()));
                }
            }
        }
        Err(AppError::Internal(format!(
            "No encoder could start the burn-in export: {}",
            failures.join("; ")
        )))
    }

    fn push(&self, start_frame: u32, frames: &[Vec<u8>]) -> AppResult<u32> {
        let mut running = lock(&self.encoder);
        if self.cancelled.load(Ordering::Acquire) {
            return Err(cancelled_error());
        }
        let next_frame = running.as_ref().map_or(0, |encoder| encoder.next_frame);
        validate_overlay_batch(next_frame, self.job.frame_count, start_frame, frames)?;
        let encoder = match running.take() {
            Some(encoder) => encoder,
            None => self.start(&frames[0])?,
        };
        let input = running.insert(encoder).input.take();
        let mut input =
            input.ok_or_else(|| AppError::Validation("Burn-in export is still writing".into()))?;

        // FFmpeg can keep this waiting. `end` must be able to get at it meanwhile.
        drop(running);
        let written = frames
            .iter()
            .try_for_each(|frame| input.write_all(frame))
            .and_then(|()| input.flush());

        if let Err(error) = written {
            // The pipe breaks when FFmpeg exits; the reason is in what it printed.
            self.wait()?;
            return Err(AppError::Internal(format!(
                "FFmpeg ended before the last drawing: {error}"
            )));
        }
        let mut running = lock(&self.encoder);
        let encoder = running.as_mut().ok_or_else(cancelled_error)?;
        encoder.input = Some(input);
        encoder.next_frame += frames.len() as u32;
        Ok(encoder.next_frame)
    }

    fn finish(&self, frame_count: u32) -> AppResult<String> {
        {
            let mut running = lock(&self.encoder);
            let encoder = running.as_mut().ok_or_else(|| {
                AppError::Validation("Burn-in export received no drawings".into())
            })?;
            let (expected, received) = (self.job.frame_count, encoder.next_frame);
            if frame_count != expected || received != expected {
                return Err(AppError::Validation(format!(
                    "Incomplete burn-in overlay stream: expected {expected}, received {received}, finish reported {frame_count}"
                )));
            }
            encoder.input.take();
        }
        let encoder = self.wait()?;

        let partial = &self.job.partial;
        if !std::fs::metadata(partial).is_ok_and(|metadata| metadata.len() > 0) {
            return Err(AppError::Internal(
                "FFmpeg completed without a non-empty Burn-in output".into(),
            ));
        }
        crate::utils::fs::replace(partial, &self.job.output)?;
        let output = self.job.output.to_string_lossy().to_string();
        log::info!("Burn-in export complete with {}: {output}", encoder.name);
        (self.progress)(100.0);
        Ok(output)
    }

    /// Waits until FFmpeg has exited by itself, or `end` has ended it.
    fn wait(&self) -> AppResult<BurnInEncoder> {
        loop {
            let mut running = lock(&self.encoder);
            let encoder = running.as_mut().ok_or_else(cancelled_error)?;
            if encoder.child.try_wait()?.is_some() {
                break;
            }
            drop(running);
            thread::sleep(Duration::from_millis(20));
        }
        let mut encoder = lock(&self.encoder).take().ok_or_else(cancelled_error)?;
        encoder.result()?;
        Ok(encoder)
    }

    /// Ends the export, even while FFmpeg keeps a push waiting.
    fn end(&self) {
        self.cancelled.store(true, Ordering::Release);
        drop(lock(&self.encoder).take());
    }
}

#[derive(Default)]
pub struct BurnInExportManager {
    sessions: Mutex<HashMap<String, Arc<BurnInSession>>>,
}

impl BurnInExportManager {
    fn add(&self, export_id: &str, session: BurnInSession) -> AppResult<()> {
        let mut sessions = lock(&self.sessions);
        if sessions.contains_key(export_id) {
            return Err(AppError::Validation(format!(
                "Burn-in export id is already active: {export_id}"
            )));
        }
        sessions.insert(export_id.to_string(), Arc::new(session));
        Ok(())
    }

    fn get(&self, export_id: &str) -> AppResult<Arc<BurnInSession>> {
        lock(&self.sessions).get(export_id).cloned().ok_or_else(|| {
            AppError::NotFound(format!("Burn-in export session not found: {export_id}"))
        })
    }

    /// Takes the next drawings. An export that cannot go on is ended and leaves nothing behind.
    fn push(&self, export_id: &str, start_frame: u32, frames_base64: &[String]) -> AppResult<u32> {
        let session = self.get(export_id)?;
        let pushed = frames_base64
            .iter()
            .map(|frame| decode_base64_frame(frame))
            .collect::<AppResult<Vec<_>>>()
            .and_then(|frames| session.push(start_frame, &frames));
        if pushed.is_err() {
            self.end(export_id);
        }
        pushed
    }

    fn finish(&self, export_id: &str, frame_count: u32) -> AppResult<String> {
        let finished = self.get(export_id)?.finish(frame_count);
        self.end(export_id);
        finished
    }

    /// Ends every export for which `ends` is true.
    fn end_where(&self, ends: impl Fn(&str, &BurnInSession) -> bool) {
        let mut ended = Vec::new();
        lock(&self.sessions).retain(|export_id, session| {
            let ends = ends(export_id, session);
            if ends {
                ended.push(Arc::clone(session));
            }
            !ends
        });
        for session in ended {
            session.end();
        }
    }

    fn end(&self, export_id: &str) {
        self.end_where(|id, _| id == export_id);
    }

    pub fn force_stop(&self) {
        self.end_where(|_, _| true);
    }

    /// Native lifecycle backstop for a webview that disappears before its
    /// frontend close guard can finish cancellation.
    pub fn abort_for_window(&self, window_label: &str) {
        self.end_where(|_, session| session.owner_window_label == window_label);
    }
}

// ─── Commands ──────────────────────────────────────────────────────────────

#[tauri::command]
#[specta]
pub async fn begin_burn_in_export(
    window: Window,
    app: AppHandle,
    request: BurnInExportRequest,
) -> AppResult<BurnInSessionInfo> {
    let owner = window.label().to_string();
    blocking::run(app, move |app| {
        let candidates = offline_encoder_candidates(request.quality.encoder_job())?;
        let job = BurnInJob::plan(&request, get_ffmpeg_path()?, candidates)?;
        let export_id = request.export_id;
        let expected_frame_count = job.frame_count;
        let session = BurnInSession::new(job, owner, progress_events(app, &export_id));
        app.state::<BurnInExportManager>()
            .add(&export_id, session)?;
        Ok(BurnInSessionInfo {
            export_id,
            expected_frame_count,
        })
    })
    .await
}

#[tauri::command]
#[specta]
pub async fn push_burn_in_overlay_batch(
    app: AppHandle,
    export_id: String,
    start_frame: u32,
    frames_base64: Vec<String>,
) -> AppResult<u32> {
    blocking::run(app, move |app| {
        app.state::<BurnInExportManager>()
            .push(&export_id, start_frame, &frames_base64)
    })
    .await
}

#[tauri::command]
#[specta]
pub async fn finish_burn_in_export(
    app: AppHandle,
    export_id: String,
    frame_count: u32,
) -> AppResult<String> {
    blocking::run(app, move |app| {
        app.state::<BurnInExportManager>()
            .finish(&export_id, frame_count)
    })
    .await
}

#[tauri::command]
#[specta]
pub async fn cancel_burn_in_export(app: AppHandle, export_id: String) -> AppResult<()> {
    blocking::run(app, move |app| {
        app.state::<BurnInExportManager>().end(&export_id);
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::ffmpeg_encoder::EncoderKind;
    use crate::inference::video::hdr_clip;
    use tempfile::TempDir;

    const NTSC: f64 = 30_000.0 / 1001.0;
    const EXPORT_ID: &str = "0b8f6f0c-4a53-4c3e-9d8a-2f1f1d0c7a11";
    const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
    const PNG_SIGNATURE_BASE64: &str = "iVBORw0KGgo=";

    fn hold(source_ms: f64, hold_duration_ms: f64) -> BurnInHold {
        BurnInHold {
            source_ms,
            hold_duration_ms,
        }
    }

    fn candidate(kind: EncoderKind, args: &str) -> EncoderCandidate {
        EncoderCandidate {
            kind,
            args: args.split(' ').map(String::from).collect(),
        }
    }

    fn x264() -> EncoderCandidate {
        candidate(EncoderKind::X264, "-c:v libx264 -preset ultrafast -crf 18")
    }

    fn unusable(kind: EncoderKind) -> EncoderCandidate {
        candidate(kind, "-c:v no_such_encoder")
    }

    fn png(bytes: usize) -> Vec<u8> {
        let mut frame = PNG_SIGNATURE.to_vec();
        frame.resize(bytes.max(8), 0);
        frame
    }

    /// A folder for one export, and the FFmpeg that makes its clip.
    struct Bench {
        ffmpeg: PathBuf,
        folder: TempDir,
    }

    impl Bench {
        /// None on a computer without FFmpeg.
        fn new() -> Option<Self> {
            Some(Self {
                ffmpeg: get_ffmpeg_path().ok()?,
                folder: tempfile::tempdir().unwrap(),
            })
        }

        /// None if FFmpeg is missing or older than version 8. FFmpeg 6 lays drawings on an HD clip
        /// in the colours of SD, and starts a Matroska clip with sound one picture late.
        fn with_ffmpeg_8() -> Option<Self> {
            Some(Self {
                ffmpeg: hdr_clip::ffmpeg()?,
                folder: tempfile::tempdir().unwrap(),
            })
        }

        fn file(&self, name: &str) -> PathBuf {
            self.folder.path().join(name)
        }

        /// Runs FFmpeg in the folder.
        fn run(&self, args: &str) -> Vec<u8> {
            let output = tied_command(&self.ffmpeg)
                .args(["-v", "error", "-y"])
                .args(args.split_whitespace())
                .current_dir(self.folder.path())
                .output()
                .unwrap();
            assert!(output.status.success(), "{args}: {output:?}");
            output.stdout
        }

        /// A clip whose picture `n` has a bright bar in column `n % 40` of its upper half,
        /// with a tone of `sound_sec`.
        fn numbered_clip(&self, name: &str, rate: &str, sec: f64, sound_sec: f64) -> PathBuf {
            self.run(&format!(
                "-f lavfi -i color=black:s=320x64:r={rate}:d={sec}
                 -f lavfi -i sine=440:r=48000:d={sound_sec}
                 -vf geq=lum='if(lt(Y,32)*eq(floor(X/8),mod(N,40)),235,16)':cb=128:cr=128
                 -c:v libx264 -preset ultrafast -crf 10 -pix_fmt yuv420p -c:a aac {name}"
            ));
            self.file(name)
        }

        /// 40 drawings. Number `n` has a bright bar in column `n` of its lower half.
        fn numbered_drawings(&self) -> Vec<Vec<u8>> {
            self.drawings(
                "-f lavfi -i color=black:s=320x64:r=1:d=40
                 -vf format=rgba,geq=r=255:g=255:b=255:a='255*gte(Y,32)*eq(floor(X/8),N)'",
            )
        }

        fn drawings(&self, source: &str) -> Vec<Vec<u8>> {
            let stream = self.run(&format!("{source} -f image2pipe -c:v png -"));
            let starts: Vec<usize> = (0..stream.len())
                .filter(|at| stream[*at..].starts_with(&PNG_SIGNATURE))
                .chain([stream.len()])
                .collect();
            starts
                .windows(2)
                .map(|range| stream[range[0]..range[1]].to_vec())
                .collect()
        }

        fn request(&self, clip: &Path, fps: f64, sec: f64) -> BurnInExportRequest {
            BurnInExportRequest {
                input_path: clip.to_string_lossy().to_string(),
                output_path: self.file("export.mp4").to_string_lossy().to_string(),
                fps,
                duration_sec: sec,
                quality: BurnInQualityPreset::Balanced,
                export_id: EXPORT_ID.to_string(),
                holds: Vec::new(),
            }
        }

        fn session(
            &self,
            request: &BurnInExportRequest,
            candidates: Vec<EncoderCandidate>,
        ) -> BurnInSession {
            let job = BurnInJob::plan(request, self.ffmpeg.clone(), candidates).unwrap();
            BurnInSession::new(job, "telestration".into(), Arc::new(|_| {}))
        }

        /// A short export with the finished file of an earlier one in its place.
        fn session_over_an_old_export(&self, candidates: Vec<EncoderCandidate>) -> BurnInSession {
            let clip = self.numbered_clip("clip.mp4", "25", 2.0, 2.0);
            std::fs::write(self.file("export.mp4"), "an earlier export").unwrap();
            self.session(&self.request(&clip, 25.0, 2.0), candidates)
        }

        fn assert_only_the_old_export_is_left(&self) {
            let mut names: Vec<String> = std::fs::read_dir(self.folder.path())
                .unwrap()
                .map(|entry| entry.unwrap().file_name().to_string_lossy().to_string())
                .collect();
            names.sort();
            assert_eq!(names, ["clip.mp4", "export.mp4"]);
            assert_eq!(
                std::fs::read(self.file("export.mp4")).unwrap(),
                b"an earlier export"
            );
        }

        /// The columns lit in the upper and in the lower half of every exported picture.
        fn lit_columns(&self) -> Vec<(usize, usize)> {
            let lit = |row: &[u8]| {
                let columns: Vec<usize> = (0..40).filter(|n| row[n * 8 + 4] > 128).collect();
                assert_eq!(columns.len(), 1, "lit columns: {columns:?}");
                columns[0]
            };
            self.run("-i export.mp4 -f rawvideo -pix_fmt gray -")
                .chunks_exact(320 * 64)
                .map(|picture| (lit(&picture[320 * 16..]), lit(&picture[320 * 48..])))
                .collect()
        }

        /// How loud the export is between two moments, from 0 to 1.
        fn loudness(&self, from_sec: f64, to_sec: f64) -> f64 {
            let sound = self.run("-i export.mp4 -vn -ac 1 -ar 8000 -f s16le -");
            let samples =
                &sound[(from_sec * 16_000.0) as usize & !1..(to_sec * 16_000.0) as usize & !1];
            let sum: f64 = samples
                .chunks_exact(2)
                .map(|sample| {
                    (f64::from(i16::from_le_bytes([sample[0], sample[1]])) / 32_768.0).powi(2)
                })
                .sum();
            (sum / (samples.len() / 2) as f64).sqrt()
        }
    }

    impl BurnInSession {
        fn push_all<'a>(&self, drawings: impl IntoIterator<Item = &'a Vec<u8>>) -> AppResult<u32> {
            let mut count = 0;
            for drawing in drawings {
                count = self.push(count, std::slice::from_ref(drawing))?;
            }
            Ok(count)
        }

        /// Pushes, for every picture of the result, the drawing of the source picture in it.
        fn export(&self, drawings: &[Vec<u8>], shown: &[usize]) {
            assert_eq!(self.job.frame_count as usize, shown.len());
            let pushed = self.push_all(shown.iter().map(|n| &drawings[n % 40]));
            self.finish(pushed.unwrap()).unwrap();
        }
    }

    /// The source picture in every picture of the result, with `freezes` as (picture, repeats).
    fn with_freezes(pictures: usize, freezes: &[(usize, usize)]) -> Vec<usize> {
        let mut shown = Vec::new();
        for picture in 0..pictures {
            shown.push(picture);
            for (_, repeats) in freezes.iter().filter(|(frozen, _)| *frozen == picture) {
                shown.extend(std::iter::repeat_n(picture, *repeats));
            }
        }
        shown
    }

    #[test]
    fn every_drawing_lies_on_the_picture_it_was_made_for() {
        let Some(bench) = Bench::new() else { return };
        let drawings = bench.numbered_drawings();
        // Matroska has time stamps in whole milliseconds.
        for (name, rate, fps) in [
            ("25.mp4", "25", 25.0),
            ("ntsc.mp4", "30000/1001", NTSC),
            ("ntsc.mkv", "30000/1001", NTSC),
            ("50.mp4", "50", 50.0),
        ] {
            if name.ends_with(".mkv") && Bench::with_ffmpeg_8().is_none() {
                continue;
            }
            let clip = bench.numbered_clip(name, rate, 60.0 / fps, 60.0 / fps);
            for freezes in [
                vec![],
                vec![(0, 20)],
                vec![(7, 38), (8, 13), (31, 58)],
                vec![(59, 25)],
            ] {
                let mut request = bench.request(&clip, fps, 60.0 / fps);
                request.holds = freezes
                    .iter()
                    .map(|&(picture, repeats)| {
                        let at_ms = (picture as f64 / fps * 1000.0).round();
                        hold(at_ms, repeats as f64 / fps * 1000.0)
                    })
                    .collect();
                let shown = with_freezes(60, &freezes);
                bench
                    .session(&request, vec![x264()])
                    .export(&drawings, &shown);

                let expected: Vec<_> = shown.iter().map(|n| (n % 40, n % 40)).collect();
                assert_eq!(bench.lit_columns(), expected, "{name} {freezes:?}");
            }
        }
    }

    #[test]
    fn an_export_at_half_the_rate_shows_every_second_picture() {
        let Some(bench) = Bench::new() else { return };
        let clip = bench.numbered_clip("clip.mp4", "50", 1.6, 1.6);
        let mut request = bench.request(&clip, 25.0, 1.6);
        request.holds = vec![hold(400.0, 1_000.0)];
        let shown: Vec<usize> = with_freezes(40, &[(10, 25)])
            .iter()
            .map(|n| n * 2)
            .collect();
        bench
            .session(&request, vec![x264()])
            .export(&bench.numbered_drawings(), &shown);
        let mp4 = std::fs::read(bench.file("export.mp4")).unwrap();
        let atom = |name: &[u8]| mp4.windows(4).position(|bytes| bytes == name).unwrap();
        assert!(atom(b"moov") < atom(b"mdat"));
        let expected: Vec<_> = shown.iter().map(|n| (n % 40, n % 40)).collect();
        assert_eq!(bench.lit_columns(), expected);
    }

    /// Phones record like this. The page counts on it: `timeOfExportedPicture` in `frameNav.ts`.
    #[test]
    fn an_unevenly_timed_clip_shows_the_picture_nearest_to_each_moment() {
        let Some(bench) = Bench::new() else { return };
        bench.numbered_clip("even.mp4", "30", 40.0 / 30.0, 40.0 / 30.0);
        bench.run(
            "-i even.mp4 -vf settb=1/90000,setpts='(N/30+0.012*sin(N*2.3))/TB' -an
             -fps_mode passthrough -enc_time_base:v 1/90000 -c:v libx264 -crf 10 clip.mp4",
        );
        let shown: Vec<usize> = (0..40).collect();
        bench
            .session(
                &bench.request(&bench.file("clip.mp4"), 30.0, 40.0 / 30.0),
                vec![x264()],
            )
            .export(&bench.numbered_drawings(), &shown);
        let expected: Vec<_> = shown.iter().map(|n| (*n, *n)).collect();
        assert_eq!(bench.lit_columns(), expected);
    }

    #[test]
    fn copy_requires_all_candidate_audio_streams_to_fit_mp4() {
        let aac = "  Stream #0:1(eng): Audio: aac (LC), 48000 Hz, stereo";
        let mixed = format!("{aac}\n  Stream #0:2: Audio: wmav2, 44100 Hz");
        assert_eq!(plan_sound(aac, 25.0, &[]), Sound::Copy);
        assert_eq!(
            plan_sound("Stream #0:1: Audio: opus, 48000 Hz", 25.0, &[]),
            Sound::Copy
        );
        assert_eq!(plan_sound(&mixed, 25.0, &[]), Sound::Aac);
        assert!(matches!(
            plan_sound(&mixed, 25.0, &[(0.0, 5.0)]),
            Sound::Freeze(_)
        ));
        assert_eq!(
            plan_sound("Stream #0:0: Video: h264", 25.0, &[(0.0, 5.0)]),
            Sound::Copy
        );
    }

    #[test]
    fn burn_in_copies_pcm_and_converts_incompatible_audio_to_aac() {
        let Some(bench) = Bench::new() else { return };
        let drawings = bench.numbered_drawings();
        for (name, codec, expected) in [
            ("linear.mov", "pcm_s16le", "pcm_s16le"),
            ("alaw.mov", "pcm_alaw", "aac"),
            ("windows.mkv", "wmav2", "aac"),
        ] {
            bench.run(&format!(
                "-f lavfi -i color=black:s=320x64:r=25:d=0.4
                 -f lavfi -i anullsrc=r=48000:cl=stereo:d=0.4
                 -c:v libx264 -pix_fmt yuv420p -c:a {codec} {name}"
            ));
            let request = bench.request(&bench.file(name), 25.0, 0.4);
            bench
                .session(&request, vec![x264()])
                .export(&drawings, &with_freezes(10, &[]));
            let info = describe(&bench.ffmpeg, &bench.file("export.mp4")).unwrap();
            assert!(info.contains(&format!("Audio: {expected}")), "{info}");
            assert_eq!(
                bench
                    .run("-i export.mp4 -an -f rawvideo -pix_fmt gray -")
                    .len(),
                10 * 320 * 64
            );
            assert!(!bench.run("-i export.mp4 -vn -f s16le -").is_empty());
        }
    }

    #[test]
    fn the_sound_stops_during_a_freeze_and_goes_on_after_it() {
        let Some(bench) = Bench::new() else { return };
        let clip = bench.numbered_clip("clip.mp4", "25", 1.6, 1.6);
        let mut request = bench.request(&clip, 25.0, 1.6);
        request.holds = vec![hold(600.0, 1_000.0)];
        bench
            .session(&request, vec![x264()])
            .export(&bench.numbered_drawings(), &with_freezes(40, &[(15, 25)]));
        assert!(bench.loudness(0.1, 0.55) > 0.05);
        assert!(bench.loudness(0.7, 1.55) < 0.001);
        assert!(bench.loudness(1.7, 2.5) > 0.05);
    }

    #[test]
    fn the_last_picture_stays_while_the_sound_goes_on() {
        let Some(bench) = Bench::new() else { return };
        let clip = bench.numbered_clip("clip.mp4", "25", 1.0, 1.6);
        let session = bench.session(&bench.request(&clip, 25.0, 1.6), vec![x264()]);
        let shown: Vec<usize> = (0..40).map(|n| n.min(24)).collect();
        session.export(&bench.numbered_drawings(), &shown);
        let expected: Vec<_> = shown.iter().map(|n| (*n, *n)).collect();
        assert_eq!(bench.lit_columns(), expected);
        assert!(bench.loudness(1.1, 1.5) > 0.05);
    }

    #[test]
    fn drawings_keep_their_colours_on_an_hd_clip_without_a_colour_tag() {
        let Some(bench) = Bench::with_ffmpeg_8() else {
            return;
        };
        const COLOURS: [(&str, [u8; 3]); 4] = [
            ("0xFF0000", [255, 0, 0]),
            ("0x22C55E", [34, 197, 94]),
            ("0x2563EB", [37, 99, 235]),
            ("0xFACC15", [250, 204, 21]),
        ];
        let clip = bench.file("clip.mp4");
        bench.run(
            "-f lavfi -i color=0x3A7D34:s=1280x720:r=25:d=0.2 -c:v libx264 -pix_fmt yuv420p clip.mp4",
        );
        assert!(is_untagged_hd(&describe(&bench.ffmpeg, &clip).unwrap()));

        // Four squares of 160 pixels on nothing.
        let squares: String = COLOURS
            .iter()
            .enumerate()
            .map(|(n, (hex, _))| {
                format!(
                    ",drawbox=x={}:y=0:w=160:h=160:c={hex}:t=fill:replace=1",
                    n * 160
                )
            })
            .collect();
        let drawing = bench.drawings(&format!(
            "-f lavfi -i color=black@0:s=1280x720:r=1:d=1,format=rgba{squares}"
        ));
        let session = bench.session(
            &bench.request(&clip, 25.0, 0.2),
            vec![candidate(EncoderKind::X264, "-c:v libx264 -qp 0")],
        );
        let count = session.push_all(drawing.iter().cycle().take(5)).unwrap();
        session.finish(count).unwrap();

        assert!(describe(&bench.ffmpeg, &bench.file("export.mp4"))
            .unwrap()
            .contains("bt709"));
        let picture = bench.run(
            "-i export.mp4 -frames:v 1 -vf scale=in_color_matrix=bt709 -f rawvideo -pix_fmt rgb24 -",
        );
        for (n, (hex, colour)) in COLOURS.iter().enumerate() {
            let at = (80 * 1280 + n * 160 + 80) * 3;
            for (shown, drawn) in picture[at..at + 3].iter().zip(colour) {
                assert!(
                    shown.abs_diff(*drawn) <= 2,
                    "{hex}: {:?}",
                    &picture[at..at + 3]
                );
            }
        }
    }

    #[test]
    fn drawings_keep_their_colours_on_an_hdr_clip() {
        let Some(bench) = Bench::with_ffmpeg_8() else {
            return;
        };
        let clip = bench.file("clip.mp4");
        hdr_clip::make(&bench.ffmpeg, &clip, "1280x720");
        // Four squares on the white column of the clip, what they are there, and how exactly. The
        // clip shows through the last one, which is as exact as the clip in `assert_colours`:
        // FFmpeg rounds differently on Intel and Apple processors.
        const SQUARES: [(&str, [u8; 3], u8); 4] = [
            ("white", [255, 255, 255], 2),
            ("0xFACC15", [250, 204, 21], 2),
            ("0xFF0000", [255, 0, 0], 2),
            ("0x2563EB@0.5", [104, 136, 204], 4),
        ];
        let squares: String = SQUARES
            .iter()
            .enumerate()
            .map(|(n, (colour, ..))| {
                format!(
                    ",drawbox=x=0:y={}:w=320:h=80:c={colour}:t=fill:replace=1",
                    n * 80
                )
            })
            .collect();
        let drawing = bench.drawings(&format!(
            "-f lavfi -i color=black@0:s=1280x720:r=1:d=1,format=rgba{squares}"
        ));

        for holds in [vec![], vec![hold(80.0, 200.0)]] {
            let mut request = bench.request(&clip, 25.0, 0.2);
            request.holds = holds;
            let session = bench.session(
                &request,
                vec![candidate(EncoderKind::X264, "-c:v libx264 -qp 0")],
            );
            let pictures = session.job.frame_count as usize;
            let count = session.push_all(drawing.iter().cycle().take(pictures));
            session.finish(count.unwrap()).unwrap();

            hdr_clip::assert_converted(&bench.ffmpeg, &bench.file("export.mp4"));
            let exported = bench.run("-i export.mp4 -f rawvideo -pix_fmt rgb24 -");
            assert_eq!(exported.len(), pictures * 1280 * 720 * 3);
            for picture in exported.chunks_exact(1280 * 720 * 3) {
                hdr_clip::assert_colours(picture, 1280, 720);
                for (n, (name, colour, tolerance)) in SQUARES.iter().enumerate() {
                    let at = ((n * 80 + 40) * 1280 + 160) * 3;
                    let shown = &picture[at..at + 3];
                    assert!(
                        shown
                            .iter()
                            .zip(colour)
                            .all(|(a, b)| a.abs_diff(*b) <= *tolerance),
                        "{name}: {shown:?}"
                    );
                }
            }
        }
    }

    /// Runs with every encoder the app would try on this computer, so on a computer with an
    /// NVIDIA or Intel graphics card it also shows whether that one can be used.
    #[test]
    fn every_encoder_of_this_computer_gives_the_same_picture() {
        let Some(bench) = Bench::new() else { return };
        bench.run(
            "-f lavfi -i testsrc2=s=640x360:r=25:d=1 -vf noise=alls=12:allf=t
             -c:v libx264 -crf 12 -pix_fmt yuv420p clip.mp4",
        );
        // Solid, half-transparent, with a soft edge, and as thin as the strokes of a letter.
        let drawing = bench.drawings(
            "-f lavfi -i color=black:s=640x360:r=1:d=1 -vf format=rgba,\
             geq=r='if(lt(X,320),250,37)':g='if(lt(Y,180),204,99)':b='if(lt(X,320),21,235)':\
             a='if(lt(Y,90),255,if(lt(Y,180),128,if(lt(Y,270),clip(255-abs(X-320),0,255),\
             255*lt(mod(X+Y,24),2))))'",
        );
        let export = |candidate: EncoderCandidate| {
            let request = bench.request(&bench.file("clip.mp4"), 25.0, 1.0);
            let session = bench.session(&request, vec![candidate]);
            let count = session.push_all(drawing.iter().cycle().take(25))?;
            session.finish(count)
        };
        export(candidate(
            EncoderKind::X264,
            "-c:v libx264 -preset ultrafast -qp 0",
        ))
        .unwrap();
        std::fs::rename(bench.file("export.mp4"), bench.file("lossless.mp4")).unwrap();

        for quality in [
            BurnInQualityPreset::Fast,
            BurnInQualityPreset::Balanced,
            BurnInQualityPreset::HighQuality,
        ] {
            for candidate in offline_encoder_candidates(quality.encoder_job()).unwrap() {
                let name = candidate.name();
                if let Err(error) = export(candidate) {
                    println!("{name} cannot be used on this computer: {error}");
                    assert_ne!(name, "libx264");
                    continue;
                }
                let report =
                    bench.run("-i export.mp4 -i lossless.mp4 -lavfi ssim=stats_file=- -f null -");
                let pictures: Vec<f64> = String::from_utf8(report)
                    .unwrap()
                    .lines()
                    .map(|line| {
                        let all = line.split("All:").nth(1).unwrap();
                        all.split(' ').next().unwrap().parse().unwrap()
                    })
                    .collect();
                let worst = pictures.iter().copied().fold(1.0, f64::min);
                println!("{quality:?} with {name}: {worst}");
                assert_eq!(pictures.len(), 25, "{quality:?} with {name}");
                assert!(worst > 0.9, "{quality:?} with {name}: {worst}");
            }
        }
    }

    #[test]
    fn an_encoder_that_does_not_work_hands_over_to_the_next() {
        let Some(bench) = Bench::new() else { return };
        let session = bench.session_over_an_old_export(vec![unusable(EncoderKind::Nvenc), x264()]);
        let drawings = bench.numbered_drawings();
        session.push(0, &drawings[..1]).unwrap();
        assert_eq!(lock(&session.encoder).as_ref().unwrap().name, "libx264");

        for n in 1..50 {
            session.push(n, &drawings[n as usize % 40..][..1]).unwrap();
        }
        session.finish(50).unwrap();
        assert_eq!(bench.lit_columns().len(), 50);
    }

    #[test]
    fn without_a_working_encoder_the_old_export_stays_and_every_reason_is_named() {
        let Some(bench) = Bench::new() else { return };
        let session = bench.session_over_an_old_export(vec![
            unusable(EncoderKind::Nvenc),
            unusable(EncoderKind::X264),
        ]);
        let error = session
            .push_all(&bench.numbered_drawings())
            .unwrap_err()
            .to_string();
        assert!(
            error.contains("h264_nvenc: ") && error.contains("libx264: "),
            "{error}"
        );
        assert_eq!(error.matches("Unknown encoder").count(), 2, "{error}");
        session.end();
        bench.assert_only_the_old_export_is_left();
    }

    #[test]
    fn when_ffmpeg_stops_midway_its_reason_is_reported_and_no_other_encoder_is_tried() {
        let Some(bench) = Bench::new() else { return };
        let mut session = bench.session_over_an_old_export(vec![x264(), x264()]);
        // Works for one picture, but not for the file.
        session.job.partial = bench.file("missing").join("export.mp4");
        let drawings = bench.numbered_drawings();
        let error = session
            .push_all(drawings.iter().cycle().take(50))
            .and_then(|count| session.finish(count))
            .unwrap_err()
            .to_string();
        assert!(error.contains("Error opening output"), "{error}");
        session.end();
        assert!(session.push(0, &drawings[..1]).is_err());
        bench.assert_only_the_old_export_is_left();
    }

    #[test]
    fn an_ffmpeg_that_was_killed_fails_the_export() {
        let Some(bench) = Bench::new() else { return };
        let session = bench.session_over_an_old_export(vec![x264()]);
        let drawings = bench.numbered_drawings();
        session.push_all(&drawings[..10]).unwrap();
        lock(&session.encoder)
            .as_mut()
            .unwrap()
            .child
            .kill()
            .unwrap();
        let error = (10..50)
            .try_for_each(|n| {
                session
                    .push(n, &drawings[n as usize % 40..][..1])
                    .map(|_| ())
            })
            .and_then(|()| session.finish(50))
            .unwrap_err()
            .to_string();
        assert!(error.contains("FFmpeg failed"), "{error}");
        session.end();
        bench.assert_only_the_old_export_is_left();
    }

    #[test]
    fn an_export_that_is_cancelled_leaves_nothing_behind() {
        let Some(bench) = Bench::new() else { return };
        let session = bench.session_over_an_old_export(vec![x264()]);
        session.push_all(&bench.numbered_drawings()).unwrap();
        session.end();
        let error = session.finish(50).unwrap_err().to_string();
        assert!(error.contains("no drawings"), "{error}");
        bench.assert_only_the_old_export_is_left();
    }

    /// FFmpeg takes no drawings while its disk or its encoder hangs.
    #[cfg(unix)]
    #[test]
    fn an_export_can_be_cancelled_while_ffmpeg_takes_no_drawings() {
        let Some(bench) = Bench::new() else { return };
        let session = bench.session_over_an_old_export(vec![x264()]);
        let drawings = bench.numbered_drawings();
        session.push(0, &drawings[..1]).unwrap();
        let pid = lock(&session.encoder).as_ref().unwrap().child.id();
        // SAFETY: stops the FFmpeg this test has started and still owns.
        assert_eq!(unsafe { libc::kill(pid as libc::pid_t, libc::SIGSTOP) }, 0);

        // More than a pipe holds.
        let large = png(4 * 1024 * 1024);
        thread::scope(|scope| {
            let waiting = scope.spawn(|| session.push(1, &[large]));
            thread::sleep(Duration::from_millis(300));
            assert!(!waiting.is_finished());
            let started = Instant::now();
            session.end();
            let error = waiting.join().unwrap().unwrap_err().to_string();
            assert!(error.contains("cancelled"), "{error}");
            assert!(started.elapsed() < Duration::from_secs(5));
        });
        bench.assert_only_the_old_export_is_left();
    }

    #[test]
    fn an_export_with_missing_drawings_is_not_finished() {
        let Some(bench) = Bench::new() else { return };
        let session = bench.session_over_an_old_export(vec![x264()]);
        session.push_all(&bench.numbered_drawings()).unwrap();
        for reported in [40, 50] {
            let error = session.finish(reported).unwrap_err().to_string();
            assert!(error.contains("expected 50, received 40"), "{error}");
        }
        session.end();
        bench.assert_only_the_old_export_is_left();
    }

    #[test]
    fn a_refused_drawing_ends_the_export() {
        let Some(bench) = Bench::new() else { return };
        let manager = BurnInExportManager::default();
        let session = bench.session_over_an_old_export(vec![x264()]);
        manager.add(EXPORT_ID, session).unwrap();
        let session = manager.get(EXPORT_ID).unwrap();
        session.push_all(&bench.numbered_drawings()).unwrap();

        let out_of_order = manager.push(EXPORT_ID, 7, &[PNG_SIGNATURE_BASE64.into()]);
        assert!(out_of_order
            .unwrap_err()
            .to_string()
            .contains("expected 40"));
        assert!(manager.get(EXPORT_ID).is_err());
        bench.assert_only_the_old_export_is_left();
    }

    #[test]
    fn a_window_takes_only_its_own_exports_with_it() {
        let Some(bench) = Bench::new() else { return };
        let clip = bench.numbered_clip("clip.mp4", "25", 0.2, 0.2);
        let manager = BurnInExportManager::default();
        for (export_id, window) in [("a", "telestration"), ("b", "main")] {
            let mut session = bench.session(&bench.request(&clip, 25.0, 0.2), vec![x264()]);
            session.owner_window_label = window.into();
            manager.add(export_id, session).unwrap();
        }
        let again = bench.session(&bench.request(&clip, 25.0, 0.2), vec![x264()]);
        assert!(manager.add("a", again).is_err());

        manager.abort_for_window("telestration");
        assert!(manager.get("a").is_err());
        assert!(manager.get("b").is_ok());
        manager.force_stop();
        assert!(manager.get("b").is_err());
    }

    #[test]
    fn a_request_that_cannot_be_exported_is_refused() {
        let Some(bench) = Bench::new() else { return };
        let clip = bench.numbered_clip("clip.mp4", "25", 0.2, 0.2);
        let refused = |change: fn(&mut BurnInExportRequest)| {
            let mut request = bench.request(&clip, 25.0, 0.2);
            change(&mut request);
            BurnInJob::plan(&request, bench.ffmpeg.clone(), vec![x264()]).is_err()
        };
        assert!(!refused(|_| {}));
        assert!(!refused(|request| request.duration_sec = 90.0 * 60.0));
        assert!(refused(|request| request
            .output_path
            .clone_from(&request.input_path)));
        #[cfg(unix)]
        {
            let alias = clip.with_file_name("alias.mp4");
            std::os::unix::fs::symlink(&clip, &alias).unwrap();
            let mut request = bench.request(&clip, 25.0, 0.2);
            request.output_path = alias.to_string_lossy().into_owned();
            assert!(BurnInJob::plan(&request, bench.ffmpeg.clone(), vec![x264()]).is_err());
        }

        assert!(refused(|request| request.fps = 0.0));
        assert!(refused(|request| request.fps = f64::NAN));
        assert!(refused(|request| request.duration_sec = -1.0));
        assert!(refused(
            |request| request.duration_sec = MAX_EXPORT_DURATION_SEC + 1.0
        ));
        assert!(refused(|request| {
            request.holds = vec![hold(0.0, MAX_EXPORT_DURATION_SEC * 1000.0)]
        }));
        assert!(refused(|request| request.export_id = "../export".into()));
        assert!(refused(
            |request| request.input_path = "/no/such/clip.mp4".into()
        ));
    }

    #[test]
    fn freezes_outside_the_clip_do_not_count() {
        let holds = [
            hold(-1.0, 1_000.0),
            hold(2_001.0, 1_000.0),
            hold(1_000.0, 0.0),
            hold(f64::NAN, 1_000.0),
            hold(2_000.0, 1_500.0),
        ];
        assert_eq!(freezes(&holds, 2.0, 25.0), [(2.0, 38.0)]);
    }

    #[test]
    fn a_whole_number_of_pictures_is_not_rounded_up() {
        assert_eq!(frames_in(18.2, 25.0), 455.0);
        assert_eq!(frames_in(18.2 + 1e-6, 25.0), 455.0);
        assert_eq!(frames_in(18.21, 25.0), 456.0);
        assert_eq!(frames_in(300.0 * 1001.0 / 30_000.0, NTSC), 300.0);
    }

    #[test]
    fn only_hd_clips_without_a_colour_tag_are_taken_for_bt709() {
        let stream = |format: &str, size: &str| {
            format!("  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), {format}, {size} [SAR 1:1 DAR 16:9], 4200 kb/s, 25 fps, 25 tbr, 12800 tbn (default)")
        };
        for untagged in [
            "yuv420p(progressive)",
            "yuv420p",
            "yuvj420p(pc, progressive)",
            "yuv422p10le(tv, progressive)",
            "yuv420p(tv, unknown/bt709/bt709, progressive)",
        ] {
            assert!(is_untagged_hd(&stream(untagged, "1920x1080")), "{untagged}");
            assert!(!is_untagged_hd(&stream(untagged, "640x360")), "{untagged}");
        }
        for tagged in [
            "yuv420p(tv, bt709, progressive)",
            "yuv420p(tv, bt709/unknown/unknown, progressive)",
            "yuv420p10le(tv, bt2020nc/bt2020/arib-std-b67, progressive)",
            "gbrp(pc, gbr/unknown/unknown, progressive)",
        ] {
            assert!(!is_untagged_hd(&stream(tagged, "1920x1080")), "{tagged}");
        }
        assert!(!is_untagged_hd(
            "Stream #0:0: Audio: aac (LC), 48000 Hz, stereo"
        ));
    }

    #[test]
    fn overlay_batch_accepts_only_the_next_bounded_png_frames() {
        assert!(validate_overlay_batch(4, 10, 4, &[png(16)]).is_ok());
        assert!(validate_overlay_batch(4, 10, 3, &[png(16)]).is_err());
        assert!(validate_overlay_batch(4, 10, 4, &[]).is_err());
        assert!(validate_overlay_batch(10, 10, 10, &[png(16)]).is_err());
        assert!(validate_overlay_batch(0, 10, 0, &[vec![0; 16]]).is_err());
        assert!(validate_overlay_batch(0, 10, 0, &[png(8), png(8)]).is_err());
    }

    #[test]
    fn base64_overlay_transport_decodes_png_without_json_byte_arrays() {
        assert_eq!(
            decode_base64_frame(PNG_SIGNATURE_BASE64).unwrap(),
            PNG_SIGNATURE
        );
        assert!(decode_base64_frame("not base64").is_err());
        assert!(decode_base64_frame("AAAA=AAA").is_err());
    }
}
