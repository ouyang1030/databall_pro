//! Burn-in VFX export (E5).
//!
//! Streams transparent PNG frames (rendered in the frontend at the video's
//! native resolution) into an FFmpeg `image2pipe` overlay input. The awaited
//! push command is the backpressure boundary: no complete frame directory is
//! materialized, and queued memory is independent of clip duration.
//!
//! Two pipelines share the overlay pass:
//!
//! - **No holds**: one FFmpeg run overlays the streamed PNGs onto the source
//!   and stream-copies audio.
//! - **Freeze-frame holds** (telestration-scenario-ux P0): the video track
//!   is rebuilt on the presentation timeline first — source slices play
//!   normally, each hold contributes a frozen-frame segment of its duration
//!   with silent audio — via per-segment encodes + the concat demuxer, then
//!   the overlay pass runs on the concatenated base. Audio is re-encoded
//!   (stream copy is impossible across the silence inserts).

use crate::commands::ffmpeg_encoder::{
    offline_encoder_candidates, EncoderCandidate, OfflineEncodeJob,
};
use crate::commands::video::get_ffmpeg_path;
use crate::error::{AppError, AppResult};
use crate::utils::path::{validate_parent_path, validate_path};
use serde::Serialize;
use specta::specta;
use specta::Type;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{Emitter, Manager, State, Window};

const MAX_BATCH_FRAMES: usize = 1;
const MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;
const MAX_BATCH_BYTES: usize = 64 * 1024 * 1024;
const MAX_EXPORT_DURATION_SEC: f64 = 6.0 * 60.0 * 60.0;
const MAX_EXPORT_FRAMES: f64 = 1_000_000.0;
const MIN_EXPORT_FREE_BYTES: u64 = 1024 * 1024 * 1024;
const BURN_IN_ENCODER_PROBE_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum BurnInQualityPreset {
    Fast,
    Balanced,
    HighQuality,
}

impl BurnInQualityPreset {
    fn ffmpeg_args(self) -> (&'static str, &'static str) {
        match self {
            Self::Fast => ("veryfast", "23"),
            Self::Balanced => ("medium", "20"),
            Self::HighQuality => ("slow", "18"),
        }
    }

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

struct BurnInSession {
    child: Child,
    stdin: Option<ChildStdin>,
    stderr_buf: Arc<Mutex<Vec<u8>>>,
    stderr_handle: Option<thread::JoinHandle<()>>,
    progress_handle: Option<thread::JoinHandle<()>>,
    expected_frame: u32,
    expected_frame_count: u32,
    fps: f64,
    presentation_sec: f64,
    ffmpeg_path: PathBuf,
    output_path: PathBuf,
    partial_output_path: PathBuf,
    work_dir: Option<PathBuf>,
    encoder_name: &'static str,
}

impl BurnInSession {
    fn close_input(&mut self) {
        self.stdin.take();
    }

    fn join_readers(&mut self) {
        if let Some(handle) = self.progress_handle.take() {
            let _ = handle.join();
        }
        if let Some(handle) = self.stderr_handle.take() {
            let _ = handle.join();
        }
    }

    fn cleanup_files(&self) {
        if let Some(work_dir) = &self.work_dir {
            if let Err(error) = std::fs::remove_dir_all(work_dir) {
                if error.kind() != std::io::ErrorKind::NotFound {
                    log::warn!("Failed to clean burn-in work dir: {error}");
                }
            }
        }
        if let Err(error) = std::fs::remove_file(&self.partial_output_path) {
            if error.kind() != std::io::ErrorKind::NotFound {
                log::warn!("Failed to clean partial burn-in output: {error}");
            }
        }
    }

    fn abort(mut self) {
        self.close_input();
        if let Err(error) = self.child.kill() {
            if error.kind() != std::io::ErrorKind::InvalidInput {
                log::warn!("Failed to terminate burn-in FFmpeg: {error}");
            }
        }
        let _ = self.child.wait();
        self.join_readers();
        self.cleanup_files();
    }
}

struct PendingBurnInSession {
    ffmpeg_path: PathBuf,
    video_input: PathBuf,
    output_path: PathBuf,
    partial_output_path: PathBuf,
    work_dir: Option<PathBuf>,
    fps: f64,
    presentation_sec: f64,
    expected_frame_count: u32,
    progress_base: f64,
    progress_span: f64,
    candidates: Vec<EncoderCandidate>,
}

impl PendingBurnInSession {
    fn cleanup_files(&self) {
        if let Some(work_dir) = &self.work_dir {
            if let Err(error) = std::fs::remove_dir_all(work_dir) {
                if error.kind() != std::io::ErrorKind::NotFound {
                    log::warn!("Failed to clean burn-in work dir: {error}");
                }
            }
        }
        if let Err(error) = std::fs::remove_file(&self.partial_output_path) {
            if error.kind() != std::io::ErrorKind::NotFound {
                log::warn!("Failed to clean partial burn-in output: {error}");
            }
        }
    }
}

enum BurnInSessionState {
    Pending(PendingBurnInSession),
    Active(BurnInSession),
}

impl BurnInSessionState {
    fn abort(self) {
        match self {
            Self::Pending(pending) => pending.cleanup_files(),
            Self::Active(session) => session.abort(),
        }
    }
}

struct BurnInSessionSlot {
    session: Mutex<Option<BurnInSessionState>>,
    cancelled: AtomicBool,
    owner_window_label: String,
}

impl BurnInSessionSlot {
    fn new(owner_window_label: String) -> Self {
        Self {
            session: Mutex::new(None),
            cancelled: AtomicBool::new(false),
            owner_window_label,
        }
    }
}

type SharedBurnInSession = Arc<BurnInSessionSlot>;

#[derive(Default)]
pub struct BurnInExportManager {
    sessions: Mutex<HashMap<String, SharedBurnInSession>>,
}

impl BurnInExportManager {
    fn reserve(&self, export_id: &str, owner_window_label: &str) -> AppResult<SharedBurnInSession> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| AppError::Internal("Burn-in session registry is poisoned".into()))?;
        if sessions.contains_key(export_id) {
            return Err(AppError::Validation(format!(
                "Burn-in export id is already active: {export_id}"
            )));
        }
        let slot = Arc::new(BurnInSessionSlot::new(owner_window_label.to_string()));
        sessions.insert(export_id.to_string(), Arc::clone(&slot));
        Ok(slot)
    }

    fn get(&self, export_id: &str) -> AppResult<SharedBurnInSession> {
        self.sessions
            .lock()
            .map_err(|_| AppError::Internal("Burn-in session registry is poisoned".into()))?
            .get(export_id)
            .cloned()
            .ok_or_else(|| {
                AppError::NotFound(format!("Burn-in export session not found: {export_id}"))
            })
    }

    fn take(&self, export_id: &str) -> AppResult<SharedBurnInSession> {
        self.sessions
            .lock()
            .map_err(|_| AppError::Internal("Burn-in session registry is poisoned".into()))?
            .remove(export_id)
            .ok_or_else(|| {
                AppError::NotFound(format!("Burn-in export session not found: {export_id}"))
            })
    }

    fn take_optional(&self, export_id: &str) -> Option<SharedBurnInSession> {
        self.sessions
            .lock()
            .ok()
            .and_then(|mut sessions| sessions.remove(export_id))
    }

    fn remove_if(&self, export_id: &str, expected: &SharedBurnInSession) {
        if let Ok(mut sessions) = self.sessions.lock() {
            if sessions
                .get(export_id)
                .is_some_and(|current| Arc::ptr_eq(current, expected))
            {
                sessions.remove(export_id);
            }
        }
    }

    pub fn force_stop(&self) {
        let sessions = self
            .sessions
            .lock()
            .map(|mut sessions| sessions.drain().map(|(_, slot)| slot).collect::<Vec<_>>())
            .unwrap_or_default();
        for slot in sessions {
            slot.cancelled.store(true, Ordering::Release);
            if let Ok(mut guard) = slot.session.lock() {
                if let Some(state) = guard.take() {
                    state.abort();
                }
            }
        }
    }

    /// Native lifecycle backstop for a webview that disappears before its
    /// frontend close guard can finish cancellation.
    pub fn abort_for_window(&self, window_label: &str) {
        let sessions = self
            .sessions
            .lock()
            .map(|mut sessions| {
                let ids = sessions
                    .iter()
                    .filter(|(_, slot)| slot.owner_window_label == window_label)
                    .map(|(id, _)| id.clone())
                    .collect::<Vec<_>>();
                ids.into_iter()
                    .filter_map(|id| sessions.remove(&id))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        for slot in sessions {
            slot.cancelled.store(true, Ordering::Release);
            if let Ok(mut guard) = slot.session.lock() {
                if let Some(state) = guard.take() {
                    state.abort();
                }
            }
        }
    }
}

fn emit_burn_in_progress(
    app: &tauri::AppHandle,
    export_id: &str,
    phase: &'static str,
    progress: f64,
) {
    let payload = BurnInProgressPayload {
        export_id: export_id.to_string(),
        phase,
        progress: progress.clamp(0.0, 100.0),
    };
    if let Err(e) = app.emit("burn-in-export-progress", payload) {
        log::warn!("Failed to emit burn-in progress event: {e}");
    }
}

fn app_burn_in_root(app: &tauri::AppHandle) -> AppResult<PathBuf> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::Internal(format!("Failed to resolve app data directory: {e}")))?;
    Ok(app_data.join("burn-in"))
}

fn validate_export_extent(duration_sec: f64, fps: f64) -> AppResult<u32> {
    if duration_sec > MAX_EXPORT_DURATION_SEC {
        return Err(AppError::Validation(format!(
            "Burn-in presentation exceeds the {:.0}-hour safety limit",
            MAX_EXPORT_DURATION_SEC / 3600.0
        )));
    }
    let expected_frames = (duration_sec * fps).ceil();
    if !expected_frames.is_finite()
        || expected_frames <= 0.0
        || expected_frames > MAX_EXPORT_FRAMES
        || expected_frames > u32::MAX as f64
    {
        return Err(AppError::Validation(format!(
            "Burn-in export exceeds the {}-frame safety limit",
            MAX_EXPORT_FRAMES as u64
        )));
    }
    Ok(expected_frames as u32)
}

fn check_export_disk_space(
    input: &Path,
    output: &Path,
    work_root: Option<&Path>,
    presentation_sec: f64,
    source_sec: f64,
    has_freezes: bool,
) -> AppResult<()> {
    let input_bytes = std::fs::metadata(input).map(|m| m.len()).unwrap_or(0);
    let timeline_ratio = (presentation_sec / source_sec).max(1.0);
    let workspace_factor = if has_freezes { 2.5 } else { 1.25 };
    let estimated = ((input_bytes as f64) * timeline_ratio * workspace_factor)
        .ceil()
        .min(u64::MAX as f64) as u64;
    let required = estimated.max(MIN_EXPORT_FREE_BYTES);
    let output_root = output.parent().unwrap_or_else(|| Path::new("."));
    for target in [Some(output_root), work_root].into_iter().flatten() {
        let available = crate::utils::disk::available_bytes(target);
        if available < required {
            return Err(AppError::Validation(format!(
                "Not enough disk space for burn-in export on {}: {:.1} GB available, approximately {:.1} GB required",
                target.display(),
                available as f64 / 1_073_741_824.0,
                required as f64 / 1_073_741_824.0
            )));
        }
    }
    Ok(())
}

// ─── Presentation-timeline segment plan (pure, unit-tested) ────────────────

/// One entry of the rebuilt video track.
#[derive(Debug, Clone, PartialEq)]
pub enum PlanSegment {
    /// Source slice `[start_sec, end_sec)` played as-is.
    Source { start_sec: f64, end_sec: f64 },
    /// The frame at `at_sec` frozen for `duration_sec`.
    Freeze { at_sec: f64, duration_sec: f64 },
}

/// Build the alternating source/freeze plan for a clip. Invalid holds
/// (non-finite, negative time, non-positive duration, beyond the clip) are
/// dropped; holds are processed in source order regardless of input order.
pub fn build_segment_plan(duration_sec: f64, holds: &[BurnInHold]) -> Vec<PlanSegment> {
    let mut valid: Vec<(f64, f64)> = holds
        .iter()
        .filter(|h| {
            h.source_ms.is_finite()
                && h.source_ms >= 0.0
                && h.source_ms / 1000.0 <= duration_sec
                && h.hold_duration_ms.is_finite()
                && h.hold_duration_ms > 0.0
        })
        .map(|h| (h.source_ms / 1000.0, h.hold_duration_ms / 1000.0))
        .collect();
    valid.sort_by(|a, b| a.0.total_cmp(&b.0));

    let mut plan = Vec::new();
    let mut cursor = 0.0_f64;
    for (at_sec, hold_sec) in valid {
        if at_sec > cursor {
            plan.push(PlanSegment::Source {
                start_sec: cursor,
                end_sec: at_sec,
            });
            cursor = at_sec;
        }
        plan.push(PlanSegment::Freeze {
            at_sec,
            duration_sec: hold_sec,
        });
    }
    if cursor < duration_sec {
        plan.push(PlanSegment::Source {
            start_sec: cursor,
            end_sec: duration_sec,
        });
    }
    plan
}

/// Input-seek timestamp for extracting the frame that is *displayed* at
/// `at_sec`.
///
/// `-ss` on an input seeks to the first frame whose PTS is **>=** the
/// timestamp, while a hold's `sourceMs` is the frame's own PTS rounded to a
/// whole millisecond (`frame_index`'s `(secs * 1000).round()`). At 29.97 /
/// 23.976 / 59.94 fps about half of all frames round UP — a frame at 66.733 ms
/// is stored as 67 ms — so seeking to the stored value lands on the NEXT frame.
/// The exported freeze then showed the frame after the one the preview froze
/// on, with the overlay still drawn for the earlier frame.
///
/// Backing off half a frame puts the seek inside the target frame's own
/// interval from either rounding direction (the ≤0.5 ms rounding error is far
/// smaller than half a frame at any sane rate), so `>=` picks the frame we
/// meant. Never seeks before zero.
fn freeze_seek_sec(at_sec: f64, fps: f64) -> f64 {
    if !fps.is_finite() || fps <= 0.0 {
        return at_sec.max(0.0);
    }
    (at_sec - 0.5 / fps).max(0.0)
}

/// The frame rate [`freeze_seek_sec`] backs off by: the clip's own.
///
/// The export rate is a different thing — 15, 25 or 30 by preset — and half
/// of *its* frame is a whole frame or more of a 50/60 fps clip, so the seek
/// landed on the frame before the one the preview froze on. Falls back to the
/// export rate only when the clip's stream line states none.
fn freeze_seek_rate(ffmpeg: &Path, input: &str, export_fps: f64) -> f64 {
    crate::inference::video::probe(ffmpeg, Path::new(input))
        .ok()
        .map(|source| source.fps)
        .filter(|fps| fps.is_finite() && *fps > 0.0)
        .unwrap_or(export_fps)
}

/// Presentation duration implied by a plan (source + frozen time).
pub fn plan_duration_sec(plan: &[PlanSegment]) -> f64 {
    plan.iter()
        .map(|s| match s {
            PlanSegment::Source { start_sec, end_sec } => end_sec - start_sec,
            PlanSegment::Freeze { duration_sec, .. } => *duration_sec,
        })
        .sum()
}

// ─── FFmpeg process helpers ────────────────────────────────────────────────

/// Run FFmpeg to completion, buffering stderr; on failure surface its last
/// line (the human-readable cause) in the error.
fn run_ffmpeg_quiet(ffmpeg: &Path, args: &[String], cancelled: &AtomicBool) -> AppResult<()> {
    let mut child = crate::utils::process::tied_command(ffmpeg)
        .args(args)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| AppError::Internal(format!("Failed to execute ffmpeg: {e}")))?;

    let stderr_buf = Arc::new(Mutex::new(Vec::new()));
    let stderr_handle = child.stderr.take().map(|mut stderr| {
        let stderr_buf = Arc::clone(&stderr_buf);
        thread::spawn(move || {
            let mut buffer = Vec::new();
            let _ = stderr.read_to_end(&mut buffer);
            if let Ok(mut destination) = stderr_buf.lock() {
                *destination = buffer;
            }
        })
    });

    let status = loop {
        if cancelled.load(Ordering::Acquire) {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(handle) = stderr_handle {
                let _ = handle.join();
            }
            return Err(AppError::Internal("Burn-in export was cancelled".into()));
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => thread::sleep(Duration::from_millis(25)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                if let Some(handle) = stderr_handle {
                    let _ = handle.join();
                }
                return Err(AppError::Internal(format!(
                    "Failed to wait for ffmpeg: {error}"
                )));
            }
        }
    };
    if let Some(handle) = stderr_handle {
        let _ = handle.join();
    }
    if !status.success() {
        let stderr = stderr_buf
            .lock()
            .ok()
            .map(|buffer| String::from_utf8_lossy(&buffer).to_string())
            .unwrap_or_default();
        let last = stderr.lines().last().unwrap_or("Unknown error");
        log::error!("ffmpeg step failed: {stderr}");
        return Err(AppError::Internal(format!("ffmpeg failed: {last}")));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn build_overlay_args(
    video_input: &Path,
    partial_output_path: &Path,
    fps: f64,
    candidate: &EncoderCandidate,
) -> Vec<String> {
    let mut args = [
        "-y",
        "-nostats",
        "-loglevel",
        "error",
        "-i",
        &video_input.to_string_lossy(),
        "-f",
        "image2pipe",
        "-framerate",
        &format!("{fps:.3}"),
        "-i",
        "pipe:0",
        "-filter_complex",
        "[0:v][1:v]overlay=shortest=1:format=auto",
    ]
    .iter()
    .map(|value| value.to_string())
    .collect::<Vec<_>>();
    args.extend(candidate.args.iter().cloned());
    args.extend(
        [
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "copy",
            "-map_metadata",
            "0",
            "-progress",
            "pipe:1",
            &partial_output_path.to_string_lossy(),
        ]
        .iter()
        .map(|value| value.to_string()),
    );
    args
}

#[allow(clippy::too_many_arguments)]
fn spawn_overlay_session(
    app: &tauri::AppHandle,
    export_id: &str,
    ffmpeg: &Path,
    video_input: &Path,
    partial_output_path: &Path,
    output_path: PathBuf,
    work_dir: Option<PathBuf>,
    fps: f64,
    presentation_sec: f64,
    expected_frame_count: u32,
    candidate: &EncoderCandidate,
    progress_base: f64,
    progress_span: f64,
) -> AppResult<BurnInSession> {
    let args = build_overlay_args(video_input, partial_output_path, fps, candidate);
    let mut command = Command::new(ffmpeg);
    // Console hiding only: the session is fed by later commands, and Linux
    // ties `tie_to_host`'s death signal to the spawning thread.
    crate::utils::process::hide_console(&mut command);
    let mut child = command
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            log::error!("Failed to spawn ffmpeg for burn-in: {e}");
            AppError::Internal(format!("Failed to execute ffmpeg: {e}"))
        })?;

    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| AppError::Internal("Failed to open burn-in FFmpeg stdin".into()))?;

    let stderr_buf = Arc::new(Mutex::new(Vec::new()));
    let stderr_handle = child.stderr.take().map(|mut stderr| {
        let stderr_buf = Arc::clone(&stderr_buf);
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = stderr.read_to_end(&mut buf);
            if let Ok(mut locked) = stderr_buf.lock() {
                *locked = buf;
            }
        })
    });

    let progress_handle = child.stdout.take().map(|stdout| {
        let app = app.clone();
        let export_id = export_id.to_string();
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                let raw_time = line
                    .strip_prefix("out_time_ms=")
                    .or_else(|| line.strip_prefix("out_time_us="));
                if let Some(raw) = raw_time {
                    if let Ok(out_time_us) = raw.parse::<f64>() {
                        if presentation_sec > 0.0 {
                            let fraction =
                                (out_time_us / (presentation_sec * 1_000_000.0)).clamp(0.0, 1.0);
                            emit_burn_in_progress(
                                &app,
                                &export_id,
                                "ffmpeg",
                                progress_base + fraction * progress_span,
                            );
                        }
                    }
                }
            }
        })
    });

    Ok(BurnInSession {
        child,
        stdin: Some(stdin),
        stderr_buf,
        stderr_handle,
        progress_handle,
        expected_frame: 0,
        expected_frame_count,
        fps,
        presentation_sec,
        ffmpeg_path: ffmpeg.to_path_buf(),
        output_path,
        partial_output_path: partial_output_path.to_path_buf(),
        work_dir,
        encoder_name: candidate.name(),
    })
}

fn probe_burn_in_encoder(
    ffmpeg: &Path,
    video_input: &Path,
    fps: f64,
    first_overlay_png: &[u8],
    candidate: &EncoderCandidate,
    cancelled: &AtomicBool,
) -> Result<(), String> {
    let mut args = [
        "-y".to_string(),
        "-nostats".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-i".to_string(),
        video_input.to_string_lossy().to_string(),
        "-f".to_string(),
        "image2pipe".to_string(),
        "-framerate".to_string(),
        format!("{fps:.3}"),
        "-i".to_string(),
        "pipe:0".to_string(),
        "-filter_complex".to_string(),
        "[0:v][1:v]overlay=shortest=1:format=auto".to_string(),
    ]
    .into_iter()
    .collect::<Vec<_>>();
    args.extend(candidate.args.iter().cloned());
    args.extend([
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
        "-frames:v".to_string(),
        "1".to_string(),
        "-an".to_string(),
        "-f".to_string(),
        "null".to_string(),
        "-".to_string(),
    ]);

    let mut child = crate::utils::process::tied_command(ffmpeg)
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("could not start FFmpeg: {error}"))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "could not open FFmpeg probe input".to_string())?;
    let write_result = stdin.write_all(first_overlay_png);
    drop(stdin);

    let stderr_buf = Arc::new(Mutex::new(Vec::new()));
    let stderr_handle = child.stderr.take().map(|mut stderr| {
        let stderr_buf = Arc::clone(&stderr_buf);
        thread::spawn(move || {
            let mut buffer = Vec::new();
            let read_result = stderr.read_to_end(&mut buffer);
            if let Ok(mut destination) = stderr_buf.lock() {
                *destination = buffer;
                if let Err(error) = read_result {
                    destination.extend_from_slice(
                        format!("\nCould not read FFmpeg stderr: {error}").as_bytes(),
                    );
                }
            }
        })
    });

    if let Err(error) = write_result {
        let _ = child.kill();
        let _ = child.wait();
        if let Some(handle) = stderr_handle {
            let _ = handle.join();
        }
        return Err(format!("could not write first overlay frame: {error}"));
    }

    let deadline = std::time::Instant::now() + BURN_IN_ENCODER_PROBE_TIMEOUT;
    let status = loop {
        if cancelled.load(Ordering::Acquire) {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(handle) = stderr_handle {
                let _ = handle.join();
            }
            return Err("export was cancelled".to_string());
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if std::time::Instant::now() < deadline => {
                thread::sleep(Duration::from_millis(20));
            }
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                if let Some(handle) = stderr_handle {
                    let _ = handle.join();
                }
                return Err("encoder initialization timed out".to_string());
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                if let Some(handle) = stderr_handle {
                    let _ = handle.join();
                }
                return Err(format!("could not wait for encoder probe: {error}"));
            }
        }
    };
    if let Some(handle) = stderr_handle {
        let _ = handle.join();
    }
    if status.success() {
        return Ok(());
    }
    let stderr = stderr_buf
        .lock()
        .ok()
        .map(|buffer| String::from_utf8_lossy(&buffer).to_string())
        .unwrap_or_default();
    Err(stderr
        .lines()
        .last()
        .unwrap_or("unknown FFmpeg encoder error")
        .to_string())
}

fn activate_burn_in_session(
    app: &tauri::AppHandle,
    export_id: &str,
    pending: PendingBurnInSession,
    first_overlay_png: &[u8],
    cancelled: &AtomicBool,
) -> AppResult<BurnInSession> {
    let mut failures = Vec::new();
    for candidate in &pending.candidates {
        match probe_burn_in_encoder(
            &pending.ffmpeg_path,
            &pending.video_input,
            pending.fps,
            first_overlay_png,
            candidate,
            cancelled,
        ) {
            Ok(()) => match spawn_overlay_session(
                app,
                export_id,
                &pending.ffmpeg_path,
                &pending.video_input,
                &pending.partial_output_path,
                pending.output_path.clone(),
                pending.work_dir.clone(),
                pending.fps,
                pending.presentation_sec,
                pending.expected_frame_count,
                candidate,
                pending.progress_base,
                pending.progress_span,
            ) {
                Ok(session) => {
                    log::info!(
                        "Burn-in selected encoder {} after first-frame initialization",
                        candidate.name()
                    );
                    return Ok(session);
                }
                Err(error) => failures.push(format!("{}: {error}", candidate.name())),
            },
            Err(error) => {
                log::warn!(
                    "Burn-in encoder {} failed first-frame initialization; trying next candidate: {error}",
                    candidate.name()
                );
                failures.push(format!("{}: {error}", candidate.name()));
                if cancelled.load(Ordering::Acquire) {
                    pending.cleanup_files();
                    return Err(AppError::Internal("Burn-in export was cancelled".into()));
                }
            }
        }
    }
    pending.cleanup_files();
    Err(AppError::Internal(format!(
        "All FFmpeg Burn-in encoders failed first-frame initialization: {}",
        failures.join("; ")
    )))
}

/// Parse `HH:MM:SS.xx` out of an FFmpeg `Duration: …` stderr line.
fn parse_ffmpeg_duration(line: &str) -> Option<f64> {
    let idx = line.find("Duration: ")?;
    let ts = line[idx + 10..].split(',').next()?.trim();
    let parts: Vec<&str> = ts.split(':').collect();
    if parts.len() != 3 {
        return None;
    }
    let h: f64 = parts[0].parse().ok()?;
    let m: f64 = parts[1].parse().ok()?;
    let s: f64 = parts[2].parse().ok()?;
    Some(h * 3600.0 + m * 60.0 + s)
}

/// Container duration of a media file, via `ffmpeg -i` stderr. Used as a
/// post-export sanity check for the presentation timeline; `None` on any
/// parse trouble (the check is best-effort, never fails an export).
fn probe_duration_sec(ffmpeg: &Path, path: &Path) -> Option<f64> {
    let out = crate::utils::process::tied_command(ffmpeg)
        .arg("-hide_banner")
        .arg("-i")
        .arg(path)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .ok()?;
    let stderr = String::from_utf8_lossy(&out.stderr);
    stderr.lines().find_map(parse_ffmpeg_duration)
}

/// Does the input have at least one audio stream? Parses `ffmpeg -i` stream
/// info from stderr — cheap and avoids an ffprobe dependency.
fn input_has_audio(ffmpeg: &Path, input: &str) -> bool {
    let output = crate::utils::process::tied_command(ffmpeg)
        .args(["-hide_banner", "-i", input])
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output();
    match output {
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr);
            stderr
                .lines()
                .any(|l| l.contains("Stream #") && l.contains("Audio:"))
        }
        Err(_) => false,
    }
}

/// Encode uniform, concat-safe segments for the presentation timeline and
/// return the concatenated base video's path inside `work_dir`.
#[allow(clippy::too_many_arguments)]
fn build_presentation_base(
    app: &tauri::AppHandle,
    export_id: &str,
    ffmpeg: &Path,
    input: &str,
    work_dir: &Path,
    plan: &[PlanSegment],
    fps: f64,
    quality: BurnInQualityPreset,
    progress_span: f64,
    cancelled: &AtomicBool,
) -> AppResult<PathBuf> {
    if cancelled.load(Ordering::Acquire) {
        return Err(AppError::Internal("Burn-in export was cancelled".into()));
    }
    // Intermediates use the requested preset but a slightly lower CRF so the
    // final overlay re-encode doesn't compound visible loss.
    let (preset, _) = quality.ffmpeg_args();
    let has_audio = input_has_audio(ffmpeg, input);
    let seek_fps = freeze_seek_rate(ffmpeg, input, fps);

    let mut list_lines = Vec::new();
    for (i, segment) in plan.iter().enumerate() {
        let seg_path = work_dir.join(format!("seg_{i:04}.mp4"));
        let seg_str = seg_path.to_string_lossy().to_string();
        let mut args: Vec<String> = vec!["-y".into(), "-nostats".into()];
        match segment {
            PlanSegment::Source { start_sec, end_sec } => {
                args.extend([
                    "-ss".into(),
                    format!("{start_sec:.3}"),
                    "-to".into(),
                    format!("{end_sec:.3}"),
                    "-i".into(),
                    input.into(),
                ]);
                if has_audio {
                    // Uniform layout so the concat demuxer can stream-copy:
                    // aac / 48 kHz / stereo on every segment.
                    args.extend([
                        "-c:a".into(),
                        "aac".into(),
                        "-ar".into(),
                        "48000".into(),
                        "-ac".into(),
                        "2".into(),
                    ]);
                } else {
                    args.push("-an".into());
                }
            }
            PlanSegment::Freeze {
                at_sec,
                duration_sec,
            } => {
                // Extract the exact frame (input seeking decodes to the
                // requested timestamp — frame-accurate), then loop it.
                let png_path = work_dir.join(format!("freeze_{i:04}.png"));
                let png_str = png_path.to_string_lossy().to_string();
                run_ffmpeg_quiet(
                    ffmpeg,
                    &[
                        "-y".into(),
                        "-nostats".into(),
                        "-ss".into(),
                        format!("{:.4}", freeze_seek_sec(*at_sec, seek_fps)),
                        "-i".into(),
                        input.into(),
                        "-frames:v".into(),
                        "1".into(),
                        png_str.clone(),
                    ],
                    cancelled,
                )?;
                args.extend([
                    "-loop".into(),
                    "1".into(),
                    "-framerate".into(),
                    format!("{fps:.3}"),
                    "-t".into(),
                    format!("{duration_sec:.3}"),
                    "-i".into(),
                    png_str,
                ]);
                if has_audio {
                    // Silent bed matching the source segments' layout.
                    args.extend([
                        "-f".into(),
                        "lavfi".into(),
                        "-t".into(),
                        format!("{duration_sec:.3}"),
                        "-i".into(),
                        "anullsrc=r=48000:cl=stereo".into(),
                        "-c:a".into(),
                        "aac".into(),
                        "-shortest".into(),
                    ]);
                } else {
                    args.push("-an".into());
                }
            }
        }
        // Uniform video encode on every segment — same codec parameters and
        // constant frame rate are what make `concat -c copy` legal.
        args.extend([
            "-r".into(),
            format!("{fps:.3}"),
            "-fps_mode".into(),
            "cfr".into(),
            "-c:v".into(),
            "libx264".into(),
            "-preset".into(),
            preset.into(),
            "-crf".into(),
            "17".into(),
            "-pix_fmt".into(),
            "yuv420p".into(),
            seg_str.clone(),
        ]);
        run_ffmpeg_quiet(ffmpeg, &args, cancelled)?;
        // concat list entries need quote-escaped paths.
        list_lines.push(format!("file '{}'", seg_str.replace('\'', "'\\''")));
        emit_burn_in_progress(
            app,
            export_id,
            "ffmpeg",
            ((i + 1) as f64 / plan.len() as f64) * progress_span,
        );
    }

    let list_path = work_dir.join("concat.txt");
    std::fs::write(&list_path, list_lines.join("\n")).map_err(AppError::from)?;

    let base_path = work_dir.join("base.mp4");
    run_ffmpeg_quiet(
        ffmpeg,
        &[
            "-y".into(),
            "-nostats".into(),
            "-f".into(),
            "concat".into(),
            "-safe".into(),
            "0".into(),
            "-i".into(),
            list_path.to_string_lossy().to_string(),
            "-c".into(),
            "copy".into(),
            base_path.to_string_lossy().to_string(),
        ],
        cancelled,
    )?;
    Ok(base_path)
}

fn partial_output_path(output_path: &Path, export_id: &str) -> AppResult<PathBuf> {
    let parent = output_path
        .parent()
        .ok_or_else(|| AppError::Validation("Burn-in output has no parent directory".into()))?;
    let file_name = output_path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| AppError::Validation("Burn-in output filename is invalid".into()))?;
    Ok(parent.join(format!(".{file_name}.{export_id}.partial.mp4")))
}

fn validate_overlay_batch(
    expected_frame: u32,
    expected_frame_count: u32,
    start_frame: u32,
    frames: &[Vec<u8>],
) -> AppResult<usize> {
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
    Ok(batch_bytes)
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

#[tauri::command]
#[specta]
pub async fn begin_burn_in_export(
    window: Window,
    app: tauri::AppHandle,
    manager: State<'_, BurnInExportManager>,
    request: BurnInExportRequest,
) -> AppResult<BurnInSessionInfo> {
    let BurnInExportRequest {
        input_path,
        output_path,
        fps,
        duration_sec,
        quality,
        export_id,
        holds,
    } = request;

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
    validate_export_extent(duration_sec, fps)?;
    if export_id.trim().is_empty() {
        return Err(AppError::Validation(
            "Burn-in export id cannot be empty".into(),
        ));
    }
    uuid::Uuid::parse_str(&export_id)
        .map_err(|_| AppError::Validation("Burn-in export id must be a UUID".into()))?;

    let input_canonical = validate_path(&input_path)?;
    let input_path_str = input_canonical.to_string_lossy().to_string();
    let output_canonical = validate_parent_path(&output_path)?;
    let partial_output = partial_output_path(&output_canonical, &export_id)?;
    if let Err(error) = std::fs::remove_file(&partial_output) {
        if error.kind() != std::io::ErrorKind::NotFound {
            return Err(AppError::from(error));
        }
    }

    let ffmpeg = get_ffmpeg_path()?;
    let candidates = offline_encoder_candidates(quality.encoder_job())?;
    emit_burn_in_progress(&app, &export_id, "ffmpeg", 0.0);

    let plan = build_segment_plan(duration_sec, &holds);
    let has_freezes = plan.iter().any(|s| matches!(s, PlanSegment::Freeze { .. }));
    let presentation_sec = plan_duration_sec(&plan);
    let expected_frame_count = validate_export_extent(presentation_sec, fps)?;
    let work_root = if has_freezes {
        let root = app_burn_in_root(&app)?;
        std::fs::create_dir_all(&root).map_err(AppError::from)?;
        Some(root)
    } else {
        None
    };
    check_export_disk_space(
        &input_canonical,
        &output_canonical,
        work_root.as_deref(),
        presentation_sec,
        duration_sec,
        has_freezes,
    )?;
    let slot = manager.reserve(&export_id, window.label())?;

    let prep_app = app.clone();
    let prep_export_id = export_id.clone();
    let prep_ffmpeg = ffmpeg.clone();
    let prep_input_path_str = input_path_str.clone();
    let prep_input_canonical = input_canonical.clone();
    let prep_partial_output = partial_output.clone();
    let prep_output_canonical = output_canonical.clone();
    let prep_plan = plan.clone();
    let prep_slot = Arc::clone(&slot);
    let prep_candidates = candidates;
    let preparation_task =
        tauri::async_runtime::spawn_blocking(move || -> AppResult<PendingBurnInSession> {
            let (video_input, work_dir, progress_base, progress_span) = if has_freezes {
                let work_dir =
                    app_burn_in_root(&prep_app)?.join(format!("segments-{prep_export_id}"));
                if let Err(error) = std::fs::remove_dir_all(&work_dir) {
                    if error.kind() != std::io::ErrorKind::NotFound {
                        return Err(AppError::from(error));
                    }
                }
                std::fs::create_dir_all(&work_dir).map_err(AppError::from)?;
                let base = build_presentation_base(
                    &prep_app,
                    &prep_export_id,
                    &prep_ffmpeg,
                    &prep_input_path_str,
                    &work_dir,
                    &prep_plan,
                    fps,
                    quality,
                    60.0,
                    &prep_slot.cancelled,
                )?;
                (base, Some(work_dir), 60.0, 40.0)
            } else {
                (prep_input_canonical, None, 0.0, 100.0)
            };

            Ok(PendingBurnInSession {
                ffmpeg_path: prep_ffmpeg,
                video_input,
                output_path: prep_output_canonical,
                partial_output_path: prep_partial_output,
                work_dir,
                fps,
                presentation_sec,
                expected_frame_count,
                progress_base,
                progress_span,
                candidates: prep_candidates,
            })
        });
    let preparation = preparation_task.await.unwrap_or_else(|error| {
        Err(AppError::Internal(format!(
            "Burn-in preparation task failed: {error}"
        )))
    });

    match preparation {
        Ok(pending) => {
            let mut guard = slot
                .session
                .lock()
                .map_err(|_| AppError::Internal("Burn-in session is poisoned".into()))?;
            if slot.cancelled.load(Ordering::Acquire) {
                drop(guard);
                pending.cleanup_files();
                return Err(AppError::Internal("Burn-in export was cancelled".into()));
            }
            *guard = Some(BurnInSessionState::Pending(pending));
            Ok(BurnInSessionInfo {
                export_id,
                expected_frame_count,
            })
        }
        Err(error) => {
            manager.remove_if(&export_id, &slot);
            if let Err(cleanup_error) = std::fs::remove_file(&partial_output) {
                if cleanup_error.kind() != std::io::ErrorKind::NotFound {
                    log::warn!("Failed to clean partial burn-in output: {cleanup_error}");
                }
            }
            let work_dir = app_burn_in_root(&app)?.join(format!("segments-{export_id}"));
            if let Err(cleanup_error) = std::fs::remove_dir_all(work_dir) {
                if cleanup_error.kind() != std::io::ErrorKind::NotFound {
                    log::warn!("Failed to clean burn-in work dir: {cleanup_error}");
                }
            }
            Err(error)
        }
    }
}

#[tauri::command]
#[specta]
pub async fn push_burn_in_overlay_batch(
    app: tauri::AppHandle,
    manager: State<'_, BurnInExportManager>,
    export_id: String,
    start_frame: u32,
    frames_base64: Vec<String>,
) -> AppResult<u32> {
    if frames_base64.is_empty() || frames_base64.len() > MAX_BATCH_FRAMES {
        return Err(AppError::Validation(format!(
            "Burn-in overlay batch must contain 1..={MAX_BATCH_FRAMES} frames"
        )));
    }
    let frames = frames_base64
        .iter()
        .map(|frame| decode_base64_frame(frame))
        .collect::<AppResult<Vec<_>>>()?;
    let slot = manager.get(&export_id)?;
    let write_slot = Arc::clone(&slot);
    let write_export_id = export_id.clone();
    let write_app = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || -> AppResult<u32> {
        let mut guard = write_slot
            .session
            .lock()
            .map_err(|_| AppError::Internal("Burn-in session is poisoned".into()))?;
        let pending_expected = match guard.as_ref() {
            Some(BurnInSessionState::Pending(pending)) => Some(pending.expected_frame_count),
            Some(BurnInSessionState::Active(_)) => None,
            None => {
                return Err(AppError::Validation(format!(
                    "Burn-in export is activating: {write_export_id}"
                )))
            }
        };
        if let Some(expected_frame_count) = pending_expected {
            validate_overlay_batch(0, expected_frame_count, start_frame, &frames)?;
            let Some(BurnInSessionState::Pending(pending)) = guard.take() else {
                unreachable!()
            };
            drop(guard);

            let mut session = activate_burn_in_session(
                &write_app,
                &write_export_id,
                pending,
                &frames[0],
                &write_slot.cancelled,
            )?;
            let write_result = (|| -> std::io::Result<()> {
                let stdin = session.stdin.as_mut().ok_or_else(|| {
                    std::io::Error::new(std::io::ErrorKind::BrokenPipe, "FFmpeg input is closed")
                })?;
                for frame in &frames {
                    stdin.write_all(frame)?;
                }
                stdin.flush()
            })();
            if let Err(error) = write_result {
                session.abort();
                return Err(AppError::Internal(format!(
                    "Failed to start the selected Burn-in encoder: {error}"
                )));
            }
            session.expected_frame = frames.len() as u32;
            if write_slot.cancelled.load(Ordering::Acquire) {
                session.abort();
                return Err(AppError::Internal("Burn-in export was cancelled".into()));
            }
            let expected_frame = session.expected_frame;
            let mut guard = write_slot
                .session
                .lock()
                .map_err(|_| AppError::Internal("Burn-in session is poisoned".into()))?;
            *guard = Some(BurnInSessionState::Active(session));
            return Ok(expected_frame);
        }

        let Some(BurnInSessionState::Active(session)) = guard.as_mut() else {
            unreachable!()
        };
        validate_overlay_batch(
            session.expected_frame,
            session.expected_frame_count,
            start_frame,
            &frames,
        )?;
        let write_result = (|| -> std::io::Result<()> {
            let stdin = session.stdin.as_mut().ok_or_else(|| {
                std::io::Error::new(std::io::ErrorKind::BrokenPipe, "FFmpeg input is closed")
            })?;
            for frame in &frames {
                stdin.write_all(frame)?;
            }
            stdin.flush()
        })();
        if let Err(error) = write_result {
            let failed = guard.take();
            drop(guard);
            if let Some(state) = failed {
                state.abort();
            }
            return Err(AppError::Internal(format!(
                "Failed to stream burn-in overlay frames: {error}"
            )));
        }
        session.expected_frame += frames.len() as u32;
        Ok(session.expected_frame)
    })
    .await
    .map_err(|error| AppError::Internal(format!("Burn-in stream task failed: {error}")))?;
    if result.is_err() {
        manager.remove_if(&export_id, &slot);
    }
    result
}

#[tauri::command]
#[specta]
pub async fn finish_burn_in_export(
    app: tauri::AppHandle,
    manager: State<'_, BurnInExportManager>,
    export_id: String,
    frame_count: u32,
) -> AppResult<String> {
    let slot = manager.take(&export_id)?;
    // Waits for FFmpeg to drain and finalise the file, probes it and moves it
    // into place: blocking work, so off the async runtime.
    let finish_export_id = export_id.clone();
    let output = tauri::async_runtime::spawn_blocking(move || {
        finish_burn_in_session(&slot, &finish_export_id, frame_count)
    })
    .await
    .map_err(|error| AppError::Internal(format!("Burn-in finish task failed: {error}")))??;
    emit_burn_in_progress(&app, &export_id, "ffmpeg", 100.0);
    Ok(output)
}

fn finish_burn_in_session(
    slot: &BurnInSessionSlot,
    export_id: &str,
    frame_count: u32,
) -> AppResult<String> {
    let mut guard = slot
        .session
        .lock()
        .map_err(|_| AppError::Internal("Burn-in session is poisoned".into()))?;
    let state = guard.take().ok_or_else(|| {
        AppError::Validation(format!("Burn-in export is still preparing: {export_id}"))
    })?;
    drop(guard);
    let mut session = match state {
        BurnInSessionState::Active(session) => session,
        BurnInSessionState::Pending(pending) => {
            pending.cleanup_files();
            return Err(AppError::Validation(
                "Burn-in export received no overlay frames".into(),
            ));
        }
    };

    if frame_count != session.expected_frame_count || session.expected_frame != frame_count {
        let expected = session.expected_frame_count;
        let received = session.expected_frame;
        session.abort();
        return Err(AppError::Validation(format!(
            "Incomplete burn-in overlay stream: expected {expected}, received {received}, finish reported {frame_count}"
        )));
    }

    session.close_input();
    let status = match session.child.wait() {
        Ok(status) => status,
        Err(error) => {
            let _ = session.child.kill();
            let _ = session.child.wait();
            session.join_readers();
            session.cleanup_files();
            return Err(AppError::Internal(format!(
                "Failed to wait for burn-in FFmpeg: {error}"
            )));
        }
    };
    session.join_readers();

    if !status.success() {
        let stderr = session
            .stderr_buf
            .lock()
            .ok()
            .map(|buffer| String::from_utf8_lossy(&buffer).to_string())
            .unwrap_or_default();
        let last = stderr.lines().last().unwrap_or("Unknown error");
        log::error!("Burn-in FFmpeg failed: {stderr}");
        session.cleanup_files();
        return Err(AppError::Internal(format!("FFmpeg failed: {last}")));
    }

    if !std::fs::metadata(&session.partial_output_path).is_ok_and(|metadata| metadata.len() > 0) {
        session.cleanup_files();
        return Err(AppError::Internal(
            "FFmpeg completed without a non-empty Burn-in output".into(),
        ));
    }

    if let Some(actual) = probe_duration_sec(&session.ffmpeg_path, &session.partial_output_path) {
        let tolerance = 1.5 / session.fps;
        if (actual - session.presentation_sec).abs() > tolerance {
            log::warn!(
                "Burn-in presentation duration mismatch: expected {:.3}s, got {actual:.3}s",
                session.presentation_sec
            );
        }
    }

    if let Err(error) =
        crate::utils::fs::replace(&session.partial_output_path, &session.output_path)
    {
        session.cleanup_files();
        return Err(error);
    }
    if let Some(work_dir) = &session.work_dir {
        if let Err(error) = std::fs::remove_dir_all(work_dir) {
            if error.kind() != std::io::ErrorKind::NotFound {
                log::warn!("Failed to clean burn-in work dir: {error}");
            }
        }
    }

    let output = session.output_path.to_string_lossy().to_string();
    log::info!(
        "Burn-in export complete with {}: {output}",
        session.encoder_name
    );
    Ok(output)
}

#[tauri::command]
#[specta]
pub async fn cancel_burn_in_export(
    manager: State<'_, BurnInExportManager>,
    export_id: String,
) -> AppResult<()> {
    let Some(slot) = manager.take_optional(&export_id) else {
        return Ok(());
    };
    slot.cancelled.store(true, Ordering::Release);
    let session = slot
        .session
        .lock()
        .map_err(|_| AppError::Internal("Burn-in session is poisoned".into()))?
        .take();
    if let Some(session) = session {
        // Kills and reaps FFmpeg and deletes the work files: off the runtime.
        tauri::async_runtime::spawn_blocking(move || session.abort())
            .await
            .map_err(|error| AppError::Internal(format!("Burn-in cancel task failed: {error}")))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hold(source_ms: f64, hold_duration_ms: f64) -> BurnInHold {
        BurnInHold {
            source_ms,
            hold_duration_ms,
        }
    }

    #[test]
    fn plan_without_holds_is_one_source_segment() {
        let plan = build_segment_plan(60.0, &[]);
        assert_eq!(
            plan,
            vec![PlanSegment::Source {
                start_sec: 0.0,
                end_sec: 60.0
            }]
        );
    }

    #[test]
    fn plan_alternates_source_and_freeze() {
        let plan = build_segment_plan(60.0, &[hold(10_000.0, 4_000.0), hold(30_000.0, 2_000.0)]);
        assert_eq!(
            plan,
            vec![
                PlanSegment::Source {
                    start_sec: 0.0,
                    end_sec: 10.0
                },
                PlanSegment::Freeze {
                    at_sec: 10.0,
                    duration_sec: 4.0
                },
                PlanSegment::Source {
                    start_sec: 10.0,
                    end_sec: 30.0
                },
                PlanSegment::Freeze {
                    at_sec: 30.0,
                    duration_sec: 2.0
                },
                PlanSegment::Source {
                    start_sec: 30.0,
                    end_sec: 60.0
                },
            ]
        );
    }

    #[test]
    fn plan_handles_hold_at_zero_and_unsorted_input() {
        let plan = build_segment_plan(20.0, &[hold(5_000.0, 1_000.0), hold(0.0, 2_000.0)]);
        assert_eq!(
            plan,
            vec![
                PlanSegment::Freeze {
                    at_sec: 0.0,
                    duration_sec: 2.0
                },
                PlanSegment::Source {
                    start_sec: 0.0,
                    end_sec: 5.0
                },
                PlanSegment::Freeze {
                    at_sec: 5.0,
                    duration_sec: 1.0
                },
                PlanSegment::Source {
                    start_sec: 5.0,
                    end_sec: 20.0
                },
            ]
        );
    }

    #[test]
    fn plan_drops_invalid_holds() {
        let plan = build_segment_plan(
            10.0,
            &[
                hold(f64::NAN, 1_000.0),
                hold(-5.0, 1_000.0),
                hold(3_000.0, 0.0),
                hold(3_000.0, -1.0),
                hold(50_000.0, 1_000.0), // beyond the clip
            ],
        );
        assert_eq!(
            plan,
            vec![PlanSegment::Source {
                start_sec: 0.0,
                end_sec: 10.0
            }]
        );
    }

    #[test]
    fn plan_allows_hold_at_clip_end() {
        let plan = build_segment_plan(10.0, &[hold(10_000.0, 2_000.0)]);
        assert_eq!(
            plan,
            vec![
                PlanSegment::Source {
                    start_sec: 0.0,
                    end_sec: 10.0
                },
                PlanSegment::Freeze {
                    at_sec: 10.0,
                    duration_sec: 2.0
                },
            ]
        );
    }

    #[test]
    fn plan_duration_matches_presentation_duration() {
        let plan = build_segment_plan(60.0, &[hold(10_000.0, 4_000.0), hold(30_000.0, 2_000.0)]);
        assert!((plan_duration_sec(&plan) - 66.0).abs() < 1e-9);
    }

    #[test]
    fn export_extent_allows_long_matches_but_rejects_runaway_jobs() {
        assert_eq!(validate_export_extent(90.0 * 60.0, 60.0).unwrap(), 324_000);
        assert!(validate_export_extent(MAX_EXPORT_DURATION_SEC + 1.0, 25.0).is_err());
        assert!(validate_export_extent(20_000.0, 60.0).is_err());
    }

    #[test]
    fn parses_ffmpeg_duration_lines() {
        let line = "  Duration: 00:01:06.04, start: 0.000000, bitrate: 4523 kb/s";
        let parsed = parse_ffmpeg_duration(line).unwrap();
        assert!((parsed - 66.04).abs() < 1e-9);
        assert_eq!(parse_ffmpeg_duration("no duration here"), None);
        assert_eq!(parse_ffmpeg_duration("Duration: N/A, start"), None);
    }

    fn png(bytes: usize) -> Vec<u8> {
        let mut frame = vec![0; bytes.max(8)];
        frame[..8].copy_from_slice(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]);
        frame
    }

    fn x264_candidate(preset: &str, crf: &str) -> EncoderCandidate {
        EncoderCandidate {
            kind: crate::commands::ffmpeg_encoder::EncoderKind::X264,
            args: ["-c:v", "libx264", "-preset", preset, "-crf", crf]
                .into_iter()
                .map(str::to_string)
                .collect(),
        }
    }

    #[test]
    fn overlay_batch_accepts_only_the_next_bounded_png_frames() {
        assert_eq!(validate_overlay_batch(4, 10, 4, &[png(16)]).unwrap(), 16);
        assert!(validate_overlay_batch(4, 10, 3, &[png(16)]).is_err());
        assert!(validate_overlay_batch(4, 10, 4, &[]).is_err());
        assert!(validate_overlay_batch(9, 10, 9, &[png(16), png(16)]).is_err());
        assert!(validate_overlay_batch(0, 10, 0, &[vec![0; 16]]).is_err());
        assert!(validate_overlay_batch(
            0,
            10,
            0,
            &(0..=MAX_BATCH_FRAMES).map(|_| png(8)).collect::<Vec<_>>()
        )
        .is_err());
    }

    #[test]
    fn base64_overlay_transport_decodes_png_without_json_byte_arrays() {
        assert_eq!(
            decode_base64_frame("iVBORw0KGgo=").unwrap(),
            [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]
        );
        assert!(decode_base64_frame("not base64").is_err());
        assert!(decode_base64_frame("AAAA=AAA").is_err());
    }

    #[test]
    fn overlay_args_use_a_piped_ordered_png_input() {
        let args = build_overlay_args(
            Path::new("/tmp/base.mp4"),
            Path::new("/tmp/partial.mp4"),
            25.0,
            &x264_candidate("medium", "20"),
        );
        let pipe_index = args.iter().position(|arg| arg == "pipe:0").unwrap();
        let image2pipe_index = args.iter().position(|arg| arg == "image2pipe").unwrap();
        assert!(image2pipe_index < pipe_index);
        assert!(args.windows(2).any(|pair| pair == ["-framerate", "25.000"]));
        assert!(args.windows(2).any(|pair| pair
            == [
                "-filter_complex",
                "[0:v][1:v]overlay=shortest=1:format=auto"
            ]));
        assert!(!args.iter().any(|arg| arg.contains("frame_%")));
    }

    #[test]
    fn manager_rejects_duplicate_ids_and_cancels_preparing_slots() {
        let manager = BurnInExportManager::default();
        let slot = manager.reserve("job", "telestration").unwrap();
        assert!(manager.reserve("job", "telestration").is_err());

        manager.force_stop();

        assert!(slot.cancelled.load(Ordering::Acquire));
        assert!(manager.get("job").is_err());
    }

    #[test]
    fn manager_cancels_only_sessions_owned_by_destroyed_window() {
        let manager = BurnInExportManager::default();
        let telestration = manager.reserve("telestration-job", "telestration").unwrap();
        let main = manager.reserve("main-job", "main").unwrap();

        manager.abort_for_window("telestration");

        assert!(telestration.cancelled.load(Ordering::Acquire));
        assert!(manager.get("telestration-job").is_err());
        assert!(!main.cancelled.load(Ordering::Acquire));
        assert!(manager.get("main-job").is_ok());
    }

    #[test]
    fn publish_replaces_existing_output_only_after_partial_is_ready() {
        let directory = tempfile::tempdir().unwrap();
        let output = directory.path().join("result.mp4");
        let partial = directory.path().join(".result.partial.mp4");
        std::fs::write(&output, b"old").unwrap();
        std::fs::write(&partial, b"new").unwrap();

        crate::utils::fs::replace(&partial, &output).unwrap();

        assert_eq!(std::fs::read(output).unwrap(), b"new");
        assert!(!partial.exists());
    }

    #[test]
    fn ffmpeg_image2pipe_smoke_preserves_frame_count_and_duration() {
        let Ok(ffmpeg) = get_ffmpeg_path() else {
            return;
        };
        if !Command::new(&ffmpeg)
            .arg("-version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
        {
            return;
        }

        let directory = tempfile::tempdir().unwrap();
        let base = directory.path().join("base.mp4");
        let overlay = directory.path().join("overlay.png");
        let output = directory.path().join("output.mp4");
        let base_status = Command::new(&ffmpeg)
            .args([
                "-y",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=64x64:d=1:r=10",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
            ])
            .arg(&base)
            .status()
            .unwrap();
        assert!(base_status.success());
        let overlay_status = Command::new(&ffmpeg)
            .args([
                "-y",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=red@0.25:s=64x64,format=rgba",
                "-frames:v",
                "1",
            ])
            .arg(&overlay)
            .status()
            .unwrap();
        assert!(overlay_status.success());

        let args = build_overlay_args(&base, &output, 10.0, &x264_candidate("veryfast", "23"));
        let mut child = Command::new(&ffmpeg)
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let png = std::fs::read(overlay).unwrap();
        {
            let stdin = child.stdin.as_mut().unwrap();
            for _ in 0..10 {
                stdin.write_all(&png).unwrap();
            }
        }
        child.stdin.take();
        let encoded = child.wait_with_output().unwrap();
        assert!(
            encoded.status.success(),
            "{}",
            String::from_utf8_lossy(&encoded.stderr)
        );
        assert!((probe_duration_sec(&ffmpeg, &output).unwrap() - 1.0).abs() <= 0.1);

        let decoded = Command::new(&ffmpeg)
            .arg("-i")
            .arg(&output)
            .args(["-map", "0:v:0", "-f", "null", "-"])
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .unwrap();
        let stderr = String::from_utf8_lossy(&decoded.stderr);
        let frame_count = stderr
            .lines()
            .rev()
            .find_map(|line| {
                let frame = line.split("frame=").nth(1)?;
                frame.split_whitespace().next()?.parse::<u32>().ok()
            })
            .unwrap();
        assert_eq!(frame_count, 10);
    }

    #[test]
    fn first_real_frame_probe_rejects_a_bad_candidate_and_accepts_x264() {
        let Ok(ffmpeg) = get_ffmpeg_path() else {
            return;
        };
        let directory = tempfile::tempdir().unwrap();
        let base = directory.path().join("base.mp4");
        let overlay = directory.path().join("overlay.png");
        assert!(Command::new(&ffmpeg)
            .args([
                "-y",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=64x64:d=1:r=10",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
            ])
            .arg(&base)
            .status()
            .unwrap()
            .success());
        assert!(Command::new(&ffmpeg)
            .args([
                "-y",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=red@0.25:s=64x64,format=rgba",
                "-frames:v",
                "1",
            ])
            .arg(&overlay)
            .status()
            .unwrap()
            .success());
        let png = std::fs::read(&overlay).unwrap();
        let cancelled = AtomicBool::new(false);
        let invalid = EncoderCandidate {
            kind: crate::commands::ffmpeg_encoder::EncoderKind::X264,
            args: ["-c:v", "databallpro_missing_encoder"]
                .into_iter()
                .map(str::to_string)
                .collect(),
        };
        assert!(probe_burn_in_encoder(&ffmpeg, &base, 10.0, &png, &invalid, &cancelled).is_err());
        probe_burn_in_encoder(
            &ffmpeg,
            &base,
            10.0,
            &png,
            &x264_candidate("veryfast", "23"),
            &cancelled,
        )
        .unwrap();
    }
    #[test]
    fn freeze_seek_lands_on_the_frame_the_preview_froze_on() {
        // 29.97 fps: frame 2 sits at 66.733 ms and `frame_index` stores it as
        // 67 ms (rounded UP). Seeking to 0.067 would pick frame 3, because
        // input `-ss` takes the first frame with PTS >= the timestamp.
        let fps: f64 = 30000.0 / 1001.0;
        let frame2 = 2.0 / fps; // 0.066733…
        let stored = (frame2 * 1000.0).round() / 1000.0; // 0.067
        assert!(
            stored > frame2,
            "this rate must round up for the test to bite"
        );

        let seek = freeze_seek_sec(stored, fps);
        assert!(
            seek > 1.0 / fps && seek < frame2,
            "seek {seek} must fall inside frame 2's interval ({}, {frame2})",
            1.0 / fps
        );

        // A rate that rounds DOWN must still resolve to the same frame.
        let frame7 = 7.0 / fps;
        let stored_down = (frame7 * 1000.0).round() / 1000.0;
        let seek_down = freeze_seek_sec(stored_down, fps);
        assert!(seek_down > 6.0 / fps && seek_down < frame7);
    }

    #[test]
    fn a_freeze_on_a_60fps_clip_is_the_frame_asked_for_at_every_export_rate() {
        let Ok(ffmpeg) = get_ffmpeg_path() else {
            return;
        };
        let directory = tempfile::tempdir().unwrap();
        let clip = directory.path().join("clip60.mp4");
        let made = Command::new(&ffmpeg)
            .args(["-v", "error", "-y", "-f", "lavfi", "-i"])
            .arg("testsrc2=size=160x90:rate=60:duration=1")
            .args(["-c:v", "libx264", "-pix_fmt", "yuv420p"])
            .arg(&clip)
            .status();
        if !made.is_ok_and(|status| status.success()) {
            return;
        }
        let frame = |args: &[&str], name: &str| {
            let png = directory.path().join(name);
            let mut command = Command::new(&ffmpeg);
            command.args(["-v", "error", "-y"]);
            if let [seek] = args {
                command.args(["-ss", seek]).arg("-i").arg(&clip);
            } else {
                command.arg("-i").arg(&clip).args(args);
            }
            assert!(command
                .args(["-frames:v", "1"])
                .arg(&png)
                .status()
                .unwrap()
                .success());
            std::fs::read(png).unwrap()
        };
        // Frame 31 sits at 516.667 ms; the frame index stores it as 517 ms.
        let wanted = frame(&["-vf", "select=eq(n\\,31)"], "wanted.png");
        let clip_str = clip.to_string_lossy();
        for export_fps in [15.0, 25.0, 30.0] {
            let rate = freeze_seek_rate(&ffmpeg, &clip_str, export_fps);
            let seek = format!("{:.4}", freeze_seek_sec(0.517, rate));
            assert!(
                frame(&[&seek], "got.png") == wanted,
                "export at {export_fps} fps froze another frame (seek {seek})"
            );
        }
    }

    #[test]
    fn freeze_seek_never_goes_negative_or_divides_by_zero() {
        assert_eq!(freeze_seek_sec(0.0, 25.0), 0.0);
        assert_eq!(freeze_seek_sec(0.01, 25.0), 0.0);
        assert_eq!(freeze_seek_sec(1.5, 0.0), 1.5);
        assert_eq!(freeze_seek_sec(1.5, f64::NAN), 1.5);
    }
}
