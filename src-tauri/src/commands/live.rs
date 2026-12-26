//! Live video capture commands
//!
//! Manages FFmpeg-based live video capture from both:
//! - Local devices (USB/HDMI capture cards via avfoundation/dshow/v4l2)
//! - Network streams (RTSP/RTMP/HLS URLs)
//!
//! Architecture: FFmpeg runs as a child process producing dual output:
//! 1. An MP4 recording that is finalized with `+faststart` after local capture.
//! 2. One-second HLS segments served by the token-gated local HTTP server.

use crate::commands::ffmpeg_encoder::{live_encoder_candidates, EncoderCandidate};
use crate::commands::video::get_ffmpeg_path;
use crate::error::{AppError, AppResult};
use crate::http::ShutdownSignal;
use crate::utils::path::validate_parent_path;
use crate::utils::redact::{command_for_log, redact_url_for_log, redact_urls_in_text};
use crate::utils::scratch;
use serde::{Deserialize, Serialize};
use specta::{specta, Type};
use std::collections::{HashMap, VecDeque};
#[cfg(not(unix))]
use std::io::Write;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

// PID statics + the atexit handler live in their own module so the
// signal-safety contract stays visually obvious — see live/pid.rs.
mod pid;
pub use pid::{
    clear_live_pid_record, init_pid_record, install_exit_handler, record_live_pids,
    sweep_orphaned_ffmpeg, DBP_FFMPEG_PID, DBP_PREVIEW_PID,
};

// HLS-over-HTTP server for the live preview pipeline — token-gated
// playlist + segment streaming.  See live/hls_server.rs.
mod hls_server;
use hls_server::{start_hls_server, ProxyParams};

// Local camera / capture-device enumeration (macOS / Windows / Linux).
// `pub mod` (not `mod` + re-export) so `bindings.rs` can reference the
// specta-generated helpers via `live::devices::discover_local_cameras` —
// `pub use` doesn't re-export the proc-macro siblings specta needs.
// macOS device-name → index lookup is used by the capture flow below.
pub mod devices;
#[cfg(target_os = "macos")]
use devices::resolve_macos_device_index;

// FFmpeg argument builders + stderr/HLS-startup plumbing.  Pure helpers
// with no shared state — see live/ffmpeg.rs.  Re-export the symbols the
// capture/preview flows below call so the import surface stays compact.
mod ffmpeg;
use ffmpeg::{
    build_device_input_args, build_network_input_args, drain_stderr, escape_tee_path, wait_for_m3u8,
};
// Used by the inline test module to exercise progress-line + segment-
// readiness helpers without exposing them from the public surface.
#[cfg(test)]
use ffmpeg::{find_first_ready_segment, is_ffmpeg_progress_line};

// Network URL classification and YouTube resolution are intentionally free of
// capture-manager state; the lifecycle consumes only their resolved result.
mod source;
pub(crate) use source::validate_stream_url;
use source::{is_hls_playlist_url, is_youtube_stream, resolve_youtube_url};

/// Maximum number of recent stderr lines retained for crash diagnostics.
const STDERR_RING_CAPACITY: usize = 200;

/// Files smaller than this cannot contain a useful MP4 media fragment.
const MIN_USEFUL_MP4_BYTES: u64 = 4 * 1024;

/// Grace periods for user-requested shutdown and app-exit cleanup.
const CAPTURE_STOP_TIMEOUT: Duration = Duration::from_secs(10);
const CAPTURE_EXIT_TIMEOUT: Duration = Duration::from_secs(12);

/// How long a stop waits for an in-flight start to roll back.
///
/// Short on purpose: this is spent on the macOS window-close path, which runs
/// synchronously on the main thread. A start checks for cancellation between
/// steps, so the realistic wait is one step, not a whole readiness poll — and
/// when it does time out the flag stays set, so the rollback still happens.
const STARTUP_CANCEL_TIMEOUT: Duration = Duration::from_millis(1500);
const PREVIEW_STOP_TIMEOUT: Duration = Duration::from_secs(2);

/// Maximum time to wait for FFmpeg to produce the first HLS segment before
/// returning an error. Device startup (avfoundation + videotoolbox init +
/// camera warm-up) can take several seconds, then the encoder still has to
/// produce a full one-second segment before FFmpeg commits it to the playlist.
pub(super) const M3U8_READY_TIMEOUT: Duration = Duration::from_secs(15);

/// Minimum size of the first HLS segment file before we consider the
/// playlist "ready". FFmpeg's HLS muxer only writes a segment's
/// `#EXTINF:` / URI pair AFTER closing the segment, so in practice the
/// file is always fully flushed by the time we see it — this threshold
/// just guards against the unlikely race of peeking mid-flush.
pub(super) const MIN_SEGMENT_BYTES: u64 = 8 * 1024;

/// Helper that locks a `Mutex` and converts poisoning into an `AppError`.
fn lock<'a, T>(m: &'a Mutex<T>, label: &str) -> AppResult<MutexGuard<'a, T>> {
    m.lock().map_err(|e: PoisonError<MutexGuard<'a, T>>| {
        AppError::Internal(format!("Lock poisoned ({label}): {e}"))
    })
}

// ============================================================================
// Types
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "type")]
pub enum CaptureSource {
    /// Local camera/capture card device
    LocalDevice { device_id: String },
    /// Network stream URL (RTSP/RTMP/HLS/HTTP).
    ///
    /// `headers` carries HTTP request headers captured alongside the URL —
    /// the Web Player flow uses this to forward `User-Agent`, `Referer`, and
    /// `Cookie` so token-protected playlists keep authorising after the
    /// originating browser tab is gone. `None` and `Some(empty)` are
    /// equivalent (the input-arg builder skips emission when the map is
    /// empty); RTSP ignores the field because FFmpeg's RTSP demuxer has
    /// no HTTP-header surface.
    NetworkStream {
        url: String,
        #[serde(default)]
        headers: Option<HashMap<String, String>>,
    },
}

/// Result returned when a live capture session starts successfully
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct LiveCaptureSession {
    /// Local HTTP URL pointing to the HLS playlist (live.m3u8).
    /// Use this with hls.js for DVR-capable live playback.
    pub hls_url: String,
    /// Path where the MP4 recording is being saved
    pub recording_path: String,
    // Rate for the live timeline until the completed MP4 has a frame index.
    pub fps: f64,
    // Duration of the usable MP4 parts preceding this playlist.
    pub recorded_seconds: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub enum CaptureStatus {
    Idle,
    Starting,
    Running,
    Stopping,
    Error { message: String },
}

// ============================================================================
// LiveStreamManager (Tauri managed state)
// ============================================================================

/// Ring buffer of recent stderr lines used for crash diagnostics.
pub type StderrRing = Arc<Mutex<VecDeque<String>>>;

/// Thread-safe manager for the FFmpeg live capture process.
///
/// Registered as Tauri managed state so all commands share the same instance.
pub struct LiveStreamManager {
    process: Arc<Mutex<Option<Child>>>,
    status: Arc<Mutex<CaptureStatus>>,
    current_recording_path: Arc<Mutex<Option<String>>>,
    /// Directory that holds HLS segments and the live.m3u8 playlist.
    current_hls_dir: Arc<Mutex<Option<PathBuf>>>,
    /// Stop signal of the running HLS server, if any. Each server gets its own
    /// signal and it is only ever raised, never lowered — a shared flag that
    /// was raised and then reset for the next session could be reset before
    /// the old accept loop (which polls every 50 ms) ever saw it.
    server_shutdown: Arc<Mutex<Option<ShutdownSignal>>>,
    /// Random token required on every HLS request; prevents other local
    /// processes from scraping the camera feed.
    hls_token: Arc<Mutex<Option<String>>>,
    /// Ring buffer of recent FFmpeg stderr lines — continuously drained by a
    /// background thread so a crashed process leaves diagnostic context behind.
    stderr_tail: StderrRing,
    /// True when the current session's MP4 output is **not** moov-at-front
    /// after a graceful close, so callers must run `finalize_mp4_faststart`
    /// to relocate moov. This is the case for the tee-based device path,
    /// which writes a plain MP4 (moov at end) to share the encoder between
    /// outputs. The multi-output network path uses `-movflags +faststart`
    /// and writes moov-at-front in-place, so this flag is `false` there.
    needs_post_finalize: Arc<Mutex<bool>>,
    proxy_params: Arc<Mutex<Option<ProxyParams>>>,
    /// The recording files of the current capture session, in order. See
    /// [`SegmentChain`].
    segment_chain: Arc<Mutex<Option<SegmentChain>>>,
    /// The encoder the session started on, so a reconnect tries it first and
    /// the segments it writes can be joined without re-encoding.
    session_encoder: Arc<Mutex<Option<String>>>,
    /// Held while a recording file is being rewritten — the watchdog's crash
    /// remux, the stop path's finalize and join — so the two never work on
    /// the same file at once.
    recording_io: Arc<Mutex<()>>,
    /// Raised when a stop arrives while a start is still in flight.
    ///
    /// A start takes tens of seconds (yt-dlp resolution, device re-enumeration,
    /// up to 15 s per encoder candidate waiting for the first segment). A
    /// `stop_live_capture` or `force_stop` landing in that window used to find
    /// no process, reset the manager to `Idle` and return — and then the start
    /// went right on to spawn FFmpeg, register its PID and publish `Running`.
    /// The capture kept the camera and kept writing into a closed project with
    /// no UI left to stop it. The start now checks this flag at every step and
    /// rolls back instead.
    startup_cancelled: Arc<AtomicBool>,
}

impl LiveStreamManager {
    pub fn new() -> Self {
        Self {
            process: Arc::new(Mutex::new(None)),
            status: Arc::new(Mutex::new(CaptureStatus::Idle)),
            current_recording_path: Arc::new(Mutex::new(None)),
            current_hls_dir: Arc::new(Mutex::new(None)),
            server_shutdown: Arc::new(Mutex::new(None)),
            hls_token: Arc::new(Mutex::new(None)),
            startup_cancelled: Arc::new(AtomicBool::new(false)),
            stderr_tail: Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_RING_CAPACITY))),
            needs_post_finalize: Arc::new(Mutex::new(false)),
            proxy_params: Arc::new(Mutex::new(None)),
            segment_chain: Arc::new(Mutex::new(None)),
            session_encoder: Arc::new(Mutex::new(None)),
            recording_io: Arc::new(Mutex::new(())),
        }
    }

    /// Kill the FFmpeg process and shut down the HLS server (used during app exit).
    ///
    /// Sends SIGTERM to FFmpeg and waits up to 12 s for it to exit
    /// cleanly, then SIGKILLs as a hard fallback. The 12 s budget covers:
    ///   1. Flushing the trailing `mdat` packets (fast).
    ///   2. Writing the `moov` atom at the end of the file (~ms).
    ///   3. Doing the faststart "second pass" that relocates `moov` to
    ///      the front of the file (proportional to total file size — a
    ///      ~10-minute 1080p H.264 recording is 1–3 s on SSD).
    ///   4. Flushing remaining HLS segments to the live.m3u8 playlist
    ///      (HLS muxer buffers up to a few segments and flushes them on
    ///      shutdown — observed taking several seconds in practice).
    ///
    /// History: was 2 s (SIGKILLed before moov landed), then 8 s
    /// (SIGKILLed mid-faststart on busier shutdowns). 12 s + SIGTERM
    /// (rather than writing 'q' to stdin, which polls slowly) brings
    /// the failure-to-finalise rate down to "essentially never" in
    /// testing.
    ///
    /// `finalize_mp4_faststart` is invoked **only** when the graceful
    /// path timed out and we had to SIGKILL FFmpeg (`ShutdownResult::
    /// Forced`). On the graceful path FFmpeg has already produced a
    /// moov-at-front MP4 on its own; re-muxing it would waste time and
    /// disk I/O.
    /// True once a stop has asked the in-flight start to give up.
    fn startup_cancelled(&self) -> bool {
        self.startup_cancelled.load(Ordering::SeqCst)
    }

    /// Ask an in-flight start to roll back, and wait (bounded) for it to do so.
    ///
    /// Returns once the manager is no longer `Starting`, or after
    /// [`STARTUP_CANCEL_TIMEOUT`]. Bounded because this runs on the macOS
    /// window-close path, which must not block AppKit indefinitely; if the
    /// wait does time out the flag is still set, so the start rolls back on
    /// its own as soon as it reaches its next checkpoint.
    fn cancel_startup_and_wait(&self) {
        let starting = self
            .status
            .lock()
            .map(|status| matches!(*status, CaptureStatus::Starting))
            .unwrap_or(false);
        if !starting {
            return;
        }
        log::info!("stop arrived during startup; asking the start to roll back");
        self.startup_cancelled.store(true, Ordering::SeqCst);

        let deadline = std::time::Instant::now() + STARTUP_CANCEL_TIMEOUT;
        while std::time::Instant::now() < deadline {
            let still_starting = self
                .status
                .lock()
                .map(|status| matches!(*status, CaptureStatus::Starting))
                .unwrap_or(false);
            if !still_starting {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        log::warn!(
            "startup did not roll back within {STARTUP_CANCEL_TIMEOUT:?}; \
             the flag stays set and it will roll back at its next checkpoint"
        );
    }

    pub fn force_stop(&self) {
        self.cancel_startup_and_wait();
        DBP_FFMPEG_PID.store(0, Ordering::SeqCst);
        clear_live_pid_record();
        stop_hls_server(&self.server_shutdown);

        // Snapshot the recording path BEFORE we tear the process down, so we
        // can finalize the MP4 below even after `current_recording_path` is
        // cleared.
        let recording_path = self
            .current_recording_path
            .lock()
            .ok()
            .and_then(|guard| guard.clone());

        // Snapshot whether this session needs a post-finalize remux —
        // device (tee) sessions always do, network (multi-output +
        // +faststart) sessions only do if we SIGKILLed mid-shutdown.
        let needs_post = self
            .needs_post_finalize
            .lock()
            .ok()
            .map(|g| *g)
            .unwrap_or(false);

        // Capture the shutdown outcome so we know whether to bother with
        // the safety-net remux below. `None` means there was no active
        // process to stop in the first place.
        let shutdown_result = if let Ok(mut process) = self.process.lock() {
            process
                .take()
                .map(|mut child| shutdown_ffmpeg_with_grace(&mut child, CAPTURE_EXIT_TIMEOUT))
        } else {
            None
        };

        // Clean up HLS temp dir on app exit
        if let Ok(mut hls_dir) = self.current_hls_dir.lock() {
            if let Some(dir) = hls_dir.take() {
                let _ = std::fs::remove_dir_all(&dir);
            }
        }
        if let Ok(mut status) = self.status.lock() {
            *status = CaptureStatus::Idle;
        }
        if let Ok(mut path) = self.current_recording_path.lock() {
            *path = None;
        }
        if let Ok(mut token) = self.hls_token.lock() {
            *token = None;
        }
        if let Ok(mut tail) = self.stderr_tail.lock() {
            tail.clear();
        }
        if let Ok(mut npf) = self.needs_post_finalize.lock() {
            *npf = false;
        }
        // The params hold the session's remote URL and whatever headers were
        // harvested for it, cookies included. The session is over.
        if let Ok(mut proxy) = self.proxy_params.lock() {
            *proxy = None;
        }
        if let Ok(mut encoder) = self.session_encoder.lock() {
            *encoder = None;
        }
        // No join here: this runs on app exit and on project open, inside a
        // shutdown budget, and joining is proportional to the recording's
        // size. A reconnected session's later segments stay beside the first
        // one on disk, named `<stem>_partN.mp4`.
        if let Ok(mut chain) = self.segment_chain.lock() {
            if let Some(chain) = chain.take() {
                if chain.parts.len() > 1 {
                    log::warn!(
                        "force_stop: capture had {} segments; left unjoined beside {}",
                        chain.parts.len(),
                        chain.primary()
                    );
                }
            }
        }

        // Run the moov-relocation remux when either:
        //   - the session was a device (tee) recording, whose MP4 is
        //     moov-at-end after a graceful close, OR
        //   - we SIGKILLed FFmpeg before it could finish its own
        //     `+faststart` pass on the network multi-output path.
        let should_remux = shutdown_result
            .is_some_and(|result| should_finalize_after_shutdown(result, needs_post));

        if should_remux {
            if let Some(path) = recording_path {
                if Path::new(&path).exists() {
                    if let Err(e) = finalize_mp4_faststart(&path) {
                        log::warn!("force_stop: MP4 remux failed: {e}");
                    }
                }
            }
        }
    }
}

/// Outcome of a graceful FFmpeg shutdown. Callers use this to decide
/// whether to run the safety-net `finalize_mp4_faststart` remux: on
/// `Graceful`, FFmpeg has already run its own `+faststart` pass and the
/// MP4 is moov-at-front; on `Forced`, we SIGKILLed before it could
/// finish, so the file may need a remux to be playable.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ShutdownResult {
    /// FFmpeg responded to our graceful signal and exited within the
    /// timeout. The MP4 is finalized; no extra remux required.
    Graceful,
    /// We had to SIGKILL — either the graceful signal couldn't be sent,
    /// or FFmpeg didn't exit before the timeout. The on-disk MP4 may be
    /// in any state; callers should attempt `finalize_mp4_faststart`
    /// as a recovery step.
    Forced,
}

/// A device recording needs a faststart remux after a graceful tee shutdown;
/// every forced shutdown gets a best-effort recovery remux.
fn should_finalize_after_shutdown(result: ShutdownResult, needs_post_finalize: bool) -> bool {
    matches!(result, ShutdownResult::Forced)
        || matches!(result, ShutdownResult::Graceful) && needs_post_finalize
}

/// Tell FFmpeg to exit cleanly and wait up to `timeout` for it to do so,
/// then SIGKILL as a fallback. Reused by `force_stop` and other shutdown
/// paths so the trailing-fragment-flush behaviour is consistent.
///
/// **Unix uses SIGTERM, not stdin 'q'.** Writing 'q' to stdin only takes
/// effect when FFmpeg's main loop next polls stdin — which can lag by
/// several seconds if FFmpeg is mid-network-read on a slow / reconnecting
/// HTTP source. SIGTERM is delivered as an async signal and FFmpeg's
/// signal handler runs immediately, kicking off the same graceful
/// shutdown ('flush packets, write moov, run +faststart pass, exit')
/// without the stdin-polling latency. Symptom that drove this change:
/// X-close left FFmpeg still writing HLS segments for the full 8 s
/// grace because 'q' wasn't reaching the muxer in time; SIGKILL then
/// caught it mid-faststart, producing an unplayable MP4.
///
/// Windows has no SIGTERM equivalent for console programs, so we fall
/// back to the original 'q'-on-stdin path there.
fn shutdown_ffmpeg_with_grace(child: &mut Child, timeout: Duration) -> ShutdownResult {
    #[cfg(unix)]
    let signal_sent = {
        // SAFETY: child.id() returns a valid pid for as long as we hold
        // the Child; libc::kill with a non-zero pid is safe (worst case
        // ESRCH if the child already exited, which we ignore).
        let pid = child.id() as i32;
        unsafe { libc::kill(pid, libc::SIGTERM) == 0 }
    };

    #[cfg(not(unix))]
    let signal_sent = child
        .stdin
        .as_mut()
        .map(|stdin| stdin.write_all(b"q").is_ok() && stdin.flush().is_ok())
        .unwrap_or(false);

    if signal_sent {
        let start = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(_)) => return ShutdownResult::Graceful,
                Ok(None) => {
                    if start.elapsed() >= timeout {
                        log::warn!("FFmpeg did not exit within {:?}, force-killing", timeout);
                        break;
                    }
                    thread::sleep(Duration::from_millis(50));
                }
                Err(_) => break,
            }
        }
    } else {
        log::warn!("FFmpeg graceful signal failed, force-killing");
    }

    let _ = child.kill();
    let _ = child.wait();
    ShutdownResult::Forced
}

/// Push a line into the stderr ring buffer, evicting the oldest line when full.
///
/// URLs are redacted on the way in. FFmpeg names its input in full whenever it
/// fails to open it — RTSP credentials, a signed CDN query, the local proxy's
/// session token — and everything in this ring is later logged and returned
/// to the frontend as the error message.
pub(super) fn push_stderr_line(tail: &StderrRing, line: String) {
    let line = redact_urls_in_text(&line);
    if let Ok(mut guard) = tail.lock() {
        if guard.len() >= STDERR_RING_CAPACITY {
            guard.pop_front();
        }
        guard.push_back(line);
    }
}

/// Return the subset of recent stderr lines that look diagnostically useful,
/// or the whole tail if no specific error pattern matched.
pub(super) fn summarize_stderr(tail: &StderrRing) -> String {
    let Ok(guard) = tail.lock() else {
        return String::new();
    };
    let filtered: Vec<&str> = guard
        .iter()
        .filter(|l| {
            let lc = l.to_ascii_lowercase();
            lc.contains("error")
                || lc.contains("permission")
                || lc.contains("discarding")
                || lc.contains("invalid")
                || lc.contains("failed")
                || lc.contains("denied")
        })
        .map(|s| s.as_str())
        .collect();
    if filtered.is_empty() {
        // No obvious error lines — return the last 3 lines so the user at least sees context.
        let n = guard.len().min(3);
        guard
            .iter()
            .rev()
            .take(n)
            .cloned()
            .collect::<Vec<_>>()
            .join("; ")
    } else {
        filtered.join("; ")
    }
}

// ============================================================================
// Disk-space guard
// ============================================================================

/// Minimum free space required to start a live recording (500 MB).
const MIN_FREE_BYTES: u64 = 500 * 1024 * 1024;

/// Fail fast if the target directory has less than `MIN_FREE_BYTES` available.
fn check_disk_space(output_path: &str) -> AppResult<()> {
    let path = std::path::Path::new(output_path);
    let dir = path.parent().unwrap_or_else(|| std::path::Path::new("."));

    let available = crate::utils::disk::available_bytes(dir);
    if available < MIN_FREE_BYTES {
        return Err(AppError::Validation(format!(
            "Not enough disk space: {:.1} GB available, need at least {:.1} GB",
            available as f64 / 1_073_741_824.0,
            MIN_FREE_BYTES as f64 / 1_073_741_824.0,
        )));
    }
    Ok(())
}

// ============================================================================
// Port helper + HLS temp dir
// ============================================================================

/// Every folder of HLS segments starts with this, so leftovers can be found.
///
/// Every normal stop removes its own, but a capture keeps every one-second
/// segment, so one lost evening is gigabytes.
pub const HLS_TEMP_DIR_PREFIX: &str = "dbp_live_";

/// Raise and forget the running HLS server's stop signal, if there is one.
fn stop_hls_server(slot: &Mutex<Option<ShutdownSignal>>) {
    if let Ok(mut signal) = slot.lock() {
        if let Some(signal) = signal.take() {
            signal.store(true, Ordering::SeqCst);
        }
    }
}

/// The recording files one capture session has written, in order.
///
/// A session starts with one file — the path the project points at. When the
/// source drops and the frontend reconnects, the new FFmpeg must not reopen
/// that file: it used to, with `-y`, which truncated everything recorded so
/// far, and a reconnect that then failed deleted it outright. Instead each
/// reconnect writes the next `<stem>_partN.mp4`, and a normal stop joins the
/// parts back into the first path (see [`join_segments`]).
#[derive(Debug, Clone, PartialEq, Eq)]
struct SegmentChain {
    /// `parts[0]` is the project's video path; never empty.
    parts: Vec<String>,
}

impl SegmentChain {
    fn primary(&self) -> &str {
        &self.parts[0]
    }
}

/// Whether `len` (a file's size, if it exists) holds a usable recording.
fn is_useful_recording(len: Option<u64>) -> bool {
    len.is_some_and(|len| len >= MIN_USEFUL_MP4_BYTES)
}

/// `/dir/live_x.mp4`, 2 → `/dir/live_x_part2.mp4`, skipping names in use.
fn next_part_path(primary: &str, from: usize, taken: impl Fn(&str) -> bool) -> String {
    // Built on the string rather than `Path::with_file_name`: on Windows that
    // joins with `\` even when `primary` uses `/`, and the chain compares
    // these paths as strings.
    let name_start = primary
        .rfind(std::path::is_separator)
        .map_or(0, |index| index + 1);
    let (dir, name) = primary.split_at(name_start);
    let stem = Path::new(name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("live");
    let mut n = from;
    loop {
        let candidate = format!("{dir}{stem}_part{n}.mp4");
        if !taken(&candidate) {
            return candidate;
        }
        n += 1;
    }
}

/// Where this start should record, given the session's chain so far.
///
/// `size_of` reports a file's length, or `None` when it does not exist. The
/// returned path never holds a usable recording, so FFmpeg may create it and
/// a failed attempt may delete it. Returns whether this start continues an
/// existing session (a reconnect) alongside the path.
fn claim_recording_path(
    chain: &mut Option<SegmentChain>,
    requested: &str,
    size_of: impl Fn(&str) -> Option<u64>,
) -> AppResult<(String, bool)> {
    if let Some(existing) = chain.as_mut() {
        if existing.parts.iter().any(|part| part == requested) {
            // Parts that never got past startup were deleted by the attempt
            // that created them; forget them before numbering the next one.
            while existing.parts.len() > 1
                && !is_useful_recording(existing.parts.last().and_then(|p| size_of(p)))
            {
                existing.parts.pop();
            }
            let last = existing.parts.last().expect("chain is never empty");
            if !is_useful_recording(size_of(last)) {
                // Nothing usable was ever written here: reuse the slot.
                return Ok((last.clone(), true));
            }
            let next = next_part_path(existing.primary(), existing.parts.len() + 1, |p| {
                size_of(p).is_some()
            });
            existing.parts.push(next.clone());
            return Ok((next, true));
        }
    }

    if is_useful_recording(size_of(requested)) {
        return Err(AppError::Validation(format!(
            "A recording already exists at {requested}; choose a new file name"
        )));
    }
    *chain = Some(SegmentChain {
        parts: vec![requested.to_string()],
    });
    Ok((requested.to_string(), false))
}

/// Leave a session's recording at `primary`, joining its segments losslessly.
///
/// `parts` are the segments that hold a usable recording, in order. One part
/// that already is `primary` needs nothing; one part elsewhere (the first
/// attempt never produced a keyframe) is moved there. Several are joined with
/// FFmpeg's concat demuxer and stream copy: the parts come from the same
/// source and — because a reconnect prefers the session's encoder — the same
/// encoder settings, which is what stream-copy concatenation needs. The join
/// is written to a sibling temp file and renamed over `primary`, so a failure
/// leaves every part exactly as it was.
fn join_segments(primary: &str, parts: &[String]) -> AppResult<()> {
    match parts {
        [] => return Ok(()),
        [only] if only == primary => return Ok(()),
        [only] => {
            return std::fs::rename(only, primary).map_err(|e| {
                AppError::Io(format!("Failed to move the recording into place: {e}"))
            });
        }
        _ => {}
    }
    let ffmpeg = get_ffmpeg_path()?;
    let primary_path = PathBuf::from(primary);
    let stem = primary_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("live");
    let list = primary_path.with_file_name(format!("{stem}.segments.txt"));
    let joined = primary_path.with_file_name(format!("{stem}.joining.mp4"));

    let body: String = parts
        .iter()
        .map(|part| format!("file '{}'\n", part.replace('\'', "'\\''")))
        .collect();
    std::fs::write(&list, body)
        .map_err(|e| AppError::Io(format!("Failed to write segment list: {e}")))?;

    let mut cmd = Command::new(&ffmpeg);
    cmd.args(["-nostdin", "-y", "-hide_banner", "-loglevel", "error"])
        .args(["-f", "concat", "-safe", "0", "-i"])
        .arg(&list)
        .args(["-map", "0", "-c", "copy", "-movflags", "+faststart"])
        .arg(&joined)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    crate::utils::process::tie_to_host(&mut cmd);

    let output = cmd.output();
    let _ = std::fs::remove_file(&list);
    let output = output
        .map_err(|e| AppError::Internal(format!("Failed to spawn ffmpeg to join segments: {e}")))?;
    if !output.status.success() {
        let _ = std::fs::remove_file(&joined);
        return Err(AppError::Internal(format!(
            "ffmpeg segment join exited with {}: {}",
            output.status,
            redact_urls_in_text(String::from_utf8_lossy(&output.stderr).trim()),
        )));
    }
    std::fs::rename(&joined, &primary_path).map_err(|e| {
        let _ = std::fs::remove_file(&joined);
        AppError::Io(format!(
            "Failed to replace the recording with the joined one: {e}"
        ))
    })?;
    for part in parts.iter().filter(|part| *part != primary) {
        let _ = std::fs::remove_file(part);
    }
    log::info!("Joined {} capture segments into {primary}", parts.len());
    Ok(())
}

/// Stop every live FFmpeg pipeline: the capture session and the network
/// preview.
///
/// One entry point because the two are separate Tauri-managed state, so every
/// shutdown path has to remember both — and one did not. `open_project`'s
/// defensive cleanup (added because the frontend's `stopLiveCapture` goes
/// stale across an HMR or a window reload) stopped the capture only, so a
/// preview left running by the same stale state kept pulling its network
/// stream, holding its HLS server thread and its port, into the next project.
///
/// Safe to call when nothing is running, and safe before either manager is
/// registered: both `force_stop`s are idempotent.
pub fn stop_all_live_pipelines(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(live) = app.try_state::<LiveStreamManager>() {
        live.force_stop();
    }
    if let Some(preview) = app.try_state::<LivePreviewManager>() {
        preview.force_stop();
    }
}

/// What a network source turns into on FFmpeg's command line.
pub(crate) struct ResolvedNetworkSource {
    /// The URL FFmpeg opens: the original, a yt-dlp re-resolution, or the
    /// local proxy playlist.
    pub url: String,
    /// Parameters the local HLS server needs to serve the proxy endpoints, or
    /// `None` when FFmpeg fetches the remote itself. Store this on the manager
    /// whose server is about to run before FFmpeg starts.
    pub proxy: Option<ProxyParams>,
    /// The headers FFmpeg is allowed to put on its own requests.
    ///
    /// Not the same set the proxy gets. `-headers` / `-referer` / `-user_agent`
    /// are options on the *input*, and FFmpeg's HLS demuxer applies them to
    /// every resource it fetches for that input — the playlist, the segments,
    /// the keys. A proxied playlist can name a segment on any host it likes, so
    /// an input that reaches hosts we did not choose is given no credentials at
    /// all; see [`ffmpeg_safe_headers`].
    pub ffmpeg_headers: HashMap<String, String>,
}

/// The subset of the harvested session headers FFmpeg may carry off-origin.
///
/// An allowlist rather than a denylist: the Web Player harvests
/// `User-Agent`, `Referer` and `Cookie` today
/// (`commands/web_player.rs`), but a header added to that harvest later must
/// default to "credential" and stay inside the proxy rather than silently
/// joining FFmpeg's command line.
///
/// - `User-Agent` passes verbatim. Content delivery commonly varies on it and
///   it carries no session authority.
/// - `Referer` passes reduced to its origin. Hotlink-protected CDNs check it,
///   but the harvested value is the logged-in page's full URL — path and query
///   included, which is exactly where a token would sit. Origin-only is what a
///   browser sends cross-origin by default
///   (`strict-origin-when-cross-origin`), so it is both the safer and the more
///   compatible answer.
/// - Everything else, `Cookie` above all, is dropped.
pub(crate) fn ffmpeg_safe_headers(
    headers: Option<&HashMap<String, String>>,
) -> HashMap<String, String> {
    let mut safe = HashMap::new();
    let Some(headers) = headers else {
        return safe;
    };
    for (name, value) in headers {
        match name.to_ascii_lowercase().as_str() {
            "user-agent" => {
                safe.insert(name.clone(), value.clone());
            }
            "referer" | "referrer" => {
                if let Some(origin) = referer_origin(value) {
                    safe.insert(name.clone(), origin);
                }
            }
            _ => {}
        }
    }
    safe
}

/// `https://host/a/b?token=1` → `https://host/`, dropping path, query and
/// fragment. An unparseable or origin-less value is dropped entirely rather
/// than forwarded as-is.
fn referer_origin(referer: &str) -> Option<String> {
    let parsed = url::Url::parse(referer).ok()?;
    let host = parsed.host_str()?;
    let scheme = parsed.scheme();
    Some(match parsed.port() {
        Some(port) => format!("{scheme}://{host}:{port}/"),
        None => format!("{scheme}://{host}/"),
    })
}

/// Decide how a network stream reaches FFmpeg — one implementation for the
/// capture path and the preview path.
///
/// They used to decide separately, and had already drifted: capture
/// re-resolved YouTube through yt-dlp and routed HLS playlists through the
/// local proxy, while preview handed the raw URL straight to FFmpeg and
/// started its HLS server with the proxy hard-wired to `None`. So the same
/// URL could fail to preview and record perfectly — a YouTube live link does
/// exactly that — with nothing in either path to suggest why. A preview whose
/// input differs from the capture's is not a preview.
pub(crate) fn resolve_network_source(
    url: &str,
    headers: Option<&HashMap<String, String>>,
    port: u16,
    token: &str,
) -> AppResult<ResolvedNetworkSource> {
    // YouTube live streams: the captured manifest is player-session-bound and
    // the CDN 403s its segments when FFmpeg fetches them directly. Re-resolve
    // to a fetchable manifest via yt-dlp and feed that to FFmpeg directly —
    // its segment URLs are absolute, so the relative-URL HLS proxy isn't
    // needed.
    if is_youtube_stream(url) {
        let referer = headers
            .and_then(|map| map.get("Referer"))
            .map(String::as_str);
        let resolved = resolve_youtube_url(url, referer)?;
        log::info!("YouTube live resolved via yt-dlp; bypassing HLS proxy");
        // The resolved manifest is on a different host from the page whose
        // session we harvested, and yt-dlp has already baked the
        // authorization into the URL's query signature. Sending the page's
        // cookies to that CDN buys nothing and is the one branch that reaches
        // a host we did not choose without passing a single origin check.
        return Ok(ResolvedNetworkSource {
            url: resolved,
            proxy: None,
            ffmpeg_headers: ffmpeg_safe_headers(headers),
        });
    }

    // An HLS playlist goes through the local proxy: it rewrites relative
    // segment URLs to absolute ones and replays the harvested headers per
    // segment, which is what keeps a token-protected playlist authorising
    // after the originating browser tab is gone.
    if is_hls_playlist_url(url) {
        let proxy_url = format!("http://127.0.0.1:{port}/proxy_playlist.m3u8?token={token}");
        // Logged without the query: `proxy_url` carries the per-session token
        // that gates the local server.
        log::info!(
            "Routing HLS playlist through local proxy: {}",
            redact_url_for_log(&proxy_url)
        );
        let proxy = ProxyParams::new(
            url.to_string(),
            headers.cloned().unwrap_or_default(),
            port,
            token.to_string(),
        )
        .map_err(AppError::Internal)?;
        return Ok(ResolvedNetworkSource {
            url: proxy_url,
            proxy: Some(proxy),
            // The proxy above holds the full harvest. FFmpeg reads a playlist
            // that can name any host, so it holds none of it.
            ffmpeg_headers: ffmpeg_safe_headers(headers),
        });
    }

    // Anything else is opened by FFmpeg directly. An HTTP(S) input that is not
    // an HLS playlist can still be a manifest — the Web Player reports DASH
    // `.mpd` URLs, and a DASH manifest names its segments by `BaseURL`, on any
    // host — so it gets the same credential-free subset as a playlist. It used
    // to keep the full harvest on the reasoning that a direct URL is one the
    // user typed; but only the Web Player supplies headers at all, and its
    // URLs are the page's choice.
    //
    // RTSP / RTMP keep the harvest as `confine-hls-session-credentials`
    // scoped it: FFmpeg's demuxers for them have no HTTP header surface, so
    // nothing is sent either way.
    let is_http = url::Url::parse(url)
        .map(|parsed| matches!(parsed.scheme(), "http" | "https"))
        .unwrap_or(true);
    Ok(ResolvedNetworkSource {
        url: url.to_string(),
        proxy: None,
        ffmpeg_headers: if is_http {
            ffmpeg_safe_headers(headers)
        } else {
            headers.cloned().unwrap_or_default()
        },
    })
}

/// Bind a loopback listener on a free port and keep it.
///
/// This used to bind, read the port, drop the listener and let the HLS server
/// bind the port again — so another process could take it in between, the
/// server failed to start, and the session still handed out a URL pointing
/// at that other process. The listener now goes to the server as-is.
fn bind_loopback_listener() -> AppResult<(TcpListener, u16)> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| AppError::Internal(format!("Failed to bind a local port: {e}")))?;
    let port = listener
        .local_addr()
        .map_err(|e| AppError::Internal(format!("Failed to get local address: {e}")))?
        .port();
    Ok((listener, port))
}

// ============================================================================
// Tauri Commands
// ============================================================================

/// Validate and canonicalize the user-selected capture destination before any
/// manager state changes. The leaf may not exist, but its parent must.
fn validate_capture_output(output_path: &str) -> AppResult<String> {
    let validated = validate_parent_path(output_path)?;
    let is_mp4 = validated
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("mp4"));
    if !is_mp4 {
        return Err(AppError::Validation(
            "Live capture output must be a .mp4 file".into(),
        ));
    }
    Ok(validated.to_string_lossy().to_string())
}

/// Give up on an in-flight start when a stop has asked it to.
///
/// Called at every point in `start_live_capture_inner` where the next step
/// would either spawn a process or publish state the UI can no longer reach:
/// before each spawn, after readiness, and before `Running`.
fn bail_if_startup_cancelled(manager: &LiveStreamManager) -> AppResult<()> {
    if manager.startup_cancelled() {
        return Err(AppError::Validation(
            "Live capture was stopped while it was starting".to_string(),
        ));
    }
    Ok(())
}

/// Atomically claim the manager's startup state. The process lock is acquired
/// before the status lock everywhere the watchdog needs both, avoiding a lock
/// order inversion while also preventing two concurrent starts.
fn begin_capture_startup(manager: &LiveStreamManager) -> AppResult<()> {
    let process = lock(&manager.process, "process")?;
    if process.is_some() {
        return Err(AppError::Validation(
            "A live capture session is already running. Stop it first.".to_string(),
        ));
    }

    let mut status = lock(&manager.status, "status")?;
    if matches!(
        *status,
        CaptureStatus::Starting | CaptureStatus::Running | CaptureStatus::Stopping
    ) {
        return Err(AppError::Validation(
            "A live capture session is already starting or running. Stop it first.".to_string(),
        ));
    }
    *status = CaptureStatus::Starting;
    // Fresh start, fresh flag: a cancellation raised for a previous attempt
    // must not abort this one.
    manager.startup_cancelled.store(false, Ordering::SeqCst);
    Ok(())
}

/// Start a live capture session.
/// This public IPC boundary owns validation and the manager state transition.
/// `start_live_capture_inner` owns source preparation and process startup. Any
/// error crossing this boundary triggers the same complete rollback.
///
/// Runs on the blocking pool: it resolves YouTube through yt-dlp,
/// re-enumerates devices and waits up to 15 s per encoder candidate for the
/// first segment — tens of seconds that must not hold a tokio worker.
///
/// A start for a path the current session already recorded to is a reconnect:
/// it records to the session's next segment instead of reopening that file
/// (see [`SegmentChain`]). A start for any other path that already holds a
/// recording is refused.
#[tauri::command]
#[specta]
pub async fn start_live_capture(
    source: CaptureSource,
    output_path: String,
    app: tauri::AppHandle,
) -> AppResult<LiveCaptureSession> {
    crate::commands::blocking::run(app, move |app| {
        use tauri::Manager;
        let manager = app.state::<LiveStreamManager>();
        let requested = validate_capture_output(&output_path)?;
        if let CaptureSource::NetworkStream { url, .. } = &source {
            validate_stream_url(url)?;
        }
        check_disk_space(&requested)?;
        begin_capture_startup(&manager)?;

        let claimed = {
            let mut chain = lock(&manager.segment_chain, "segment_chain")?;
            claim_recording_path(&mut chain, &requested, |path| {
                std::fs::metadata(path).ok().map(|meta| meta.len())
            })
        };
        let (output_path, reconnecting) = match claimed {
            Ok(claimed) => claimed,
            Err(error) => {
                *lock(&manager.status, "status")? = CaptureStatus::Idle;
                return Err(error);
            }
        };
        if reconnecting {
            log::info!("Live capture reconnect: recording the next segment to {output_path}");
        }

        match start_live_capture_inner(source, output_path, reconnecting, &manager, app.clone()) {
            Ok(session) => Ok(session),
            Err(error) => {
                log::error!("Live capture startup failed: {error}");
                rollback_startup(&manager);
                // A failed reconnect keeps the chain: the segments already
                // recorded still need joining when the session stops. A
                // failed first start leaves nothing to keep.
                if let Ok(mut chain) = manager.segment_chain.lock() {
                    if !reconnecting {
                        *chain = None;
                    } else if let Some(recording) = chain.as_mut() {
                        // This attempt never produced media. Only drop its
                        // own stub, never a missing part at finalization.
                        if recording.parts.len() > 1
                            && recording.parts.last().is_some_and(|path| {
                                !is_useful_recording(std::fs::metadata(path).ok().map(|m| m.len()))
                            })
                        {
                            recording.parts.pop();
                        }
                    }
                }
                Err(error)
            }
        }
    })
    .await
}

/// Prepare the source, HLS relay and FFmpeg candidates after the command
/// boundary has claimed `CaptureStatus::Starting`.
fn start_live_capture_inner(
    source: CaptureSource,
    output_path: String,
    reconnecting: bool,
    manager: &LiveStreamManager,
    app: tauri::AppHandle,
) -> AppResult<LiveCaptureSession> {
    // Shut down any previous HLS server and clean up its temp dir before
    // starting a new session. The old server has its own stop signal, so
    // raising it here cannot be undone by anything this session does.
    stop_hls_server(&manager.server_shutdown);

    if let Some(dir) = lock(&manager.current_hls_dir, "hls_dir")?.take() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    lock(&manager.stderr_tail, "stderr_tail")?.clear();

    // The claimed path holds no usable recording; clear any stub a crashed
    // attempt left so `-n` below does not refuse to create it.
    if Path::new(&output_path).exists() {
        std::fs::remove_file(&output_path)
            .map_err(|e| AppError::Io(format!("Failed to clear an empty recording stub: {e}")))?;
    }

    let ffmpeg = get_ffmpeg_path()?;
    let parts = lock(&manager.segment_chain, "segment_chain")?.clone();
    let recorded_seconds = match parts {
        Some(chain) => previous_duration(&ffmpeg, &chain.parts)?,
        None => 0.0,
    };
    bail_if_startup_cancelled(manager)?;
    let (listener, port) = bind_loopback_listener()?;

    let hls_dir = scratch::create(HLS_TEMP_DIR_PREFIX)?;
    *lock(&manager.current_hls_dir, "hls_dir")? = Some(hls_dir.clone());
    let hls_m3u8 = hls_dir.join("live.m3u8");
    let hls_seg_pattern = hls_dir.join("seg%05d.ts");

    // Generate a per-session random token so other local processes can't scrape the stream.
    let token = uuid::Uuid::new_v4().to_string().replace('-', "");
    let hls_url = format!("http://127.0.0.1:{port}/live.m3u8?token={token}");
    *lock(&manager.hls_token, "hls_token")? = Some(token.clone());

    // A device session must not inherit the previous network session's proxy
    // parameters — they carry that session's remote URL and its harvested
    // headers. Cleared up front; the network arm below sets them if needed.
    *lock(&manager.proxy_params, "proxy_params")? = None;

    // Build input args based on source type.
    //
    // For LocalDevice on macOS, `device_id` from the frontend is the
    // device NAME (set in `discover_local_cameras`). AVFoundation indices
    // shift between FFmpeg invocations, so we re-enumerate here to find
    // the device's CURRENT index — otherwise the preview (matched by
    // name via WebRTC) and the recording (opened by the stale index via
    // FFmpeg) can end up on different physical cameras.
    //
    // `audio_map` is the `-map` specifier the output topology uses for
    // audio (e.g. "0:a:0?" or "1:a:0?"). `None` means no audio track —
    // either the device has no companion audio (Windows headless) or the
    // network stream is video-only.
    let (input_args, audio_map): (Vec<String>, Option<String>) = match &source {
        CaptureSource::LocalDevice { device_id } => {
            #[cfg(target_os = "macos")]
            {
                let resolved = resolve_macos_device_index(device_id)?;
                log::info!("Resolved camera '{device_id}' -> AVFoundation index '{resolved}'");
                build_device_input_args(&resolved)
            }
            #[cfg(not(target_os = "macos"))]
            {
                build_device_input_args(device_id)
            }
        }
        // Network sources carry audio in-band when the publisher provides
        // it; the `?` on the map keeps the command valid for audio-less
        // streams (DVR feeds, IP cameras with mic disabled).
        CaptureSource::NetworkStream { url, headers } => {
            let resolved = resolve_network_source(url, headers.as_ref(), port, &token)?;
            // Read by the HLS server through the `Arc` below; set before the
            // server starts serving, and before FFmpeg asks it for anything.
            *lock(&manager.proxy_params, "proxy_params")? = resolved.proxy;
            // `resolved.ffmpeg_headers`, never the raw harvest: what FFmpeg is
            // allowed to carry is the resolver's decision, per input kind.
            (
                build_network_input_args(&resolved.url, &resolved.ffmpeg_headers),
                Some("0:a:0?".to_string()),
            )
        }
    };

    // Output topology depends on the source — see comment per branch.
    //
    // The HLS sub-muxer always writes 1-second segments aligned to a
    // 1-second GOP (cuts perceived live latency to ~2-3 s end-to-end).
    let seg_str = hls_seg_pattern.to_string_lossy().replace('\\', "/");
    let m3u8_str = hls_m3u8.to_string_lossy().replace('\\', "/");
    let hls_sub_args = format!(
        "[f=hls:hls_time=1:hls_list_size=0:hls_flags=independent_segments\
         :hls_segment_filename={seg_str}]{m3u8_str}"
    );

    // `needs_post_finalize` tells `force_stop` / `stop_live_capture`
    // whether they need to run the remux pass to relocate `moov` after
    // the session ends. True only for the tee path; the multi-output
    // path uses FFmpeg's own `+faststart` and produces moov-at-front
    // in place.
    let needs_post_finalize = match &source {
        CaptureSource::LocalDevice { .. } => true,
        CaptureSource::NetworkStream { .. } => false,
    };

    let mut encoder_plan: Vec<Option<EncoderCandidate>> = match &source {
        CaptureSource::LocalDevice { .. } => {
            live_encoder_candidates()?.into_iter().map(Some).collect()
        }
        CaptureSource::NetworkStream { .. } => vec![None],
    };
    // A reconnect's segment is joined to the earlier ones by stream copy,
    // which needs matching encoder settings: try the session's encoder first.
    if reconnecting {
        if let Some(previous) = lock(&manager.session_encoder, "session_encoder")?.clone() {
            encoder_plan.sort_by_key(|candidate| {
                candidate.as_ref().map(EncoderCandidate::name) != Some(previous.as_str())
            });
        }
    }

    // Construct each attempt from scratch. Local devices get one candidate
    // at a time so a compiled-but-unusable hardware wrapper can fail during
    // real initialization without preventing a software fallback. Network
    // streams remain stream-copy and therefore have a single attempt.
    let build_command = |candidate: Option<&EncoderCandidate>| -> Command {
        let mut cmd = Command::new(&ffmpeg);
        // `-n`, never `-y`: the recording path was claimed as empty, and if
        // that ever stops being true FFmpeg must refuse rather than truncate
        // a recording. The HLS outputs go to a fresh scratch dir.
        cmd.arg("-n");
        cmd.args(&input_args);

        let apply_stream_maps = |cmd: &mut Command| {
            cmd.args(["-map", "0:v:0?"]);
            if let Some(am) = &audio_map {
                cmd.args(["-map", am]);
            }
        };

        match &source {
            CaptureSource::LocalDevice { .. } => {
                // Encode once and fan out to MP4 + HLS. The MP4 is finalized
                // after capture because tee cannot perform faststart safely.
                apply_stream_maps(&mut cmd);
                let candidate = candidate.expect("local capture requires an encoder candidate");
                cmd.args(&candidate.args);
                if audio_map.is_some() {
                    cmd.args(["-c:a", "aac", "-b:a", "128k"]);
                }
                cmd.arg("-f").arg("tee");
                // Escaped, not interpolated raw: `|` in the destination would
                // otherwise open a second tee output — see [`escape_tee_path`].
                let mp4_path = escape_tee_path(&output_path);
                cmd.arg(format!("[f=mp4]{mp4_path}|{hls_sub_args}"));
            }
            CaptureSource::NetworkStream { .. } => {
                let has_audio = audio_map.is_some();
                let apply_codec_args = |cmd: &mut Command| {
                    cmd.args(["-c:v", "copy"]);
                    if has_audio {
                        cmd.args(["-c:a", "aac"]);
                    }
                };

                apply_stream_maps(&mut cmd);
                apply_codec_args(&mut cmd);
                cmd.args(["-f", "mp4", "-movflags", "+faststart"]);
                cmd.arg(&output_path);

                apply_stream_maps(&mut cmd);
                apply_codec_args(&mut cmd);
                cmd.args([
                    "-f",
                    "hls",
                    "-hls_time",
                    "1",
                    "-hls_list_size",
                    "0",
                    "-hls_flags",
                    "independent_segments",
                    "-hls_segment_filename",
                    &seg_str,
                ]);
                cmd.arg(&m3u8_str);
            }
        }

        cmd.stdin(Stdio::piped());
        cmd.stdout(Stdio::null());
        cmd.stderr(Stdio::piped());
        cmd
    };

    // Publish stable session metadata before starting the server and before
    // readiness polling. The attempt cleanup deliberately keeps these values
    // so the same token/URL can survive a hardware-to-software retry.
    *lock(&manager.current_recording_path, "recording_path")? = Some(output_path.clone());
    *lock(&manager.needs_post_finalize, "needs_post_finalize")? = needs_post_finalize;

    // The server must be available before a proxied network HLS input starts.
    // It also remains stable across local-device encoder retries.
    let shutdown: ShutdownSignal = Arc::new(AtomicBool::new(false));
    *lock(&manager.server_shutdown, "shutdown")? = Some(Arc::clone(&shutdown));
    start_hls_server(
        listener,
        hls_dir.clone(),
        shutdown,
        Arc::clone(&manager.hls_token),
        Arc::clone(&manager.proxy_params),
    );

    let mut startup_error: Option<AppError> = None;
    let selected_encoder = 'attempts: {
        for candidate in &encoder_plan {
            let attempt_name = candidate
                .as_ref()
                .map(EncoderCandidate::name)
                .unwrap_or("stream-copy");
            let hardware = candidate
                .as_ref()
                .is_some_and(|value| value.kind.is_hardware());
            log::info!("Trying live capture encoder: {attempt_name} (hardware={hardware})");

            // Do not spawn anything the stop path can no longer see.
            if manager.startup_cancelled() {
                log::info!("live capture start cancelled before spawning {attempt_name}");
                cleanup_failed_live_attempt(manager, &hls_dir, &output_path);
                return Err(AppError::Validation(
                    "Live capture was stopped while it was starting".to_string(),
                ));
            }

            let cmd = build_command(candidate.as_ref());
            log::info!("Starting FFmpeg live capture: {}", command_for_log(&cmd));

            let mut child = match crate::utils::process::spawn_tied(cmd) {
                Ok(child) => child,
                Err(error) => {
                    log::warn!("Live encoder {attempt_name} could not spawn FFmpeg: {error}");
                    cleanup_failed_live_attempt(manager, &hls_dir, &output_path);
                    startup_error = Some(AppError::Internal(format!(
                        "Failed to start FFmpeg with {attempt_name}: {error}"
                    )));
                    continue;
                }
            };

            DBP_FFMPEG_PID.store(child.id() as i32, Ordering::SeqCst);
            // Mirror it to disk: the in-memory tracker dies with the process,
            // and a crash is exactly when we need to know this PID next launch.
            record_live_pids();
            if let Some(stderr) = child.stderr.take() {
                drain_stderr(stderr, Arc::clone(&manager.stderr_tail));
            }
            *lock(&manager.process, "process")? = Some(child);

            match wait_for_m3u8(&hls_m3u8, &hls_dir, &manager.process, &manager.stderr_tail) {
                Ok(()) => {
                    // A stop can have landed during the readiness wait — the
                    // longest window in the whole start. The process exists
                    // now, so tear it down rather than just bailing.
                    if manager.startup_cancelled() {
                        log::info!(
                            "live capture start cancelled after {attempt_name} became ready"
                        );
                        cleanup_failed_live_attempt(manager, &hls_dir, &output_path);
                        return Err(AppError::Validation(
                            "Live capture was stopped while it was starting".to_string(),
                        ));
                    }
                    break 'attempts attempt_name;
                }
                Err(error) => {
                    log::warn!("Live encoder {attempt_name} failed before readiness: {error}");
                    cleanup_failed_live_attempt(manager, &hls_dir, &output_path);
                    startup_error = Some(error);
                }
            }
        }
        let error = startup_error.expect("every failed FFmpeg attempt records its error");
        return Err(error);
    };

    let fps = ffmpeg::find_first_ready_segment(&hls_m3u8, &hls_dir, 1)
        .and_then(|path| crate::inference::video::probe(&ffmpeg, &path).ok())
        .map_or(0.0, |p| p.fps);
    bail_if_startup_cancelled(manager)?;
    *lock(&manager.status, "status")? = CaptureStatus::Running;
    if !reconnecting {
        *lock(&manager.session_encoder, "session_encoder")? =
            (selected_encoder != "stream-copy").then(|| selected_encoder.to_string());
    }

    spawn_watchdog(
        Arc::clone(&manager.process),
        Arc::clone(&manager.status),
        Arc::clone(&manager.current_recording_path),
        Arc::clone(&manager.stderr_tail),
        Arc::clone(&manager.recording_io),
        app,
    );

    log::info!(
        "Live capture started with {} — recording to: {output_path}, HLS on {}",
        selected_encoder,
        redact_url_for_log(&hls_url)
    );

    Ok(LiveCaptureSession {
        hls_url,
        recording_path: output_path,
        fps,
        recorded_seconds,
    })
}

fn previous_duration(ffmpeg: &Path, parts: &[String]) -> AppResult<f64> {
    let mut seconds = 0.0;
    for path in parts.iter().take(parts.len().saturating_sub(1)) {
        let duration = crate::inference::video::probe(ffmpeg, Path::new(path))
            .map_err(|e| AppError::Io(format!("Could not time recording part {path}: {e}")))?
            .duration_s;
        if !duration.is_finite() || duration <= 0.0 {
            return Err(AppError::Io(format!(
                "Unknown duration of recording part {path}"
            )));
        }
        seconds += duration;
    }
    Ok(seconds)
}

/// Fully release one failed startup attempt while preserving the session's
/// HLS server, token, and stable URL for the next encoder candidate.
///
/// Deleting `output_path` is safe because it was claimed empty
/// ([`claim_recording_path`]): whatever is there now is this attempt's own
/// partial output, never an earlier recording.
fn cleanup_failed_live_attempt(manager: &LiveStreamManager, hls_dir: &Path, output_path: &str) {
    DBP_FFMPEG_PID.store(0, Ordering::SeqCst);

    // Killing and reaping before deleting outputs is what releases the camera
    // handle and prevents the next FFmpeg process from racing the old writer.
    if let Ok(mut process) = manager.process.lock() {
        if let Some(mut child) = process.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    let _ = std::fs::remove_file(output_path);
    if let Ok(entries) = std::fs::read_dir(hls_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                let _ = std::fs::remove_dir_all(path);
            } else {
                let _ = std::fs::remove_file(path);
            }
        }
    }
    if let Ok(mut tail) = manager.stderr_tail.lock() {
        tail.clear();
    }
}

/// Tear down any partially-initialized session state after a startup failure.
/// Never panics — best-effort cleanup under lock poisoning.
///
/// Also deletes an unusably small MP4 that FFmpeg may have created before
/// failing. Larger partial recordings are preserved for potential recovery.
fn rollback_startup(manager: &LiveStreamManager) {
    DBP_FFMPEG_PID.store(0, Ordering::SeqCst);

    // Snapshot the recording path BEFORE we clear it below so we can
    // remove the stub after killing the child. Ordering matters: killing
    // first makes sure FFmpeg can't race us by writing a moov header
    // between the metadata check and the unlink.
    let touched_path = manager
        .current_recording_path
        .lock()
        .ok()
        .and_then(|guard| guard.clone());

    if let Ok(mut p) = manager.process.lock() {
        if let Some(mut child) = p.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    if let Ok(mut d) = manager.current_hls_dir.lock() {
        if let Some(dir) = d.take() {
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
    if let Ok(mut rp) = manager.current_recording_path.lock() {
        *rp = None;
    }
    if let Ok(mut t) = manager.hls_token.lock() {
        *t = None;
    }
    if let Ok(mut proxy) = manager.proxy_params.lock() {
        *proxy = None;
    }
    if let Ok(mut tail) = manager.stderr_tail.lock() {
        tail.clear();
    }
    stop_hls_server(&manager.server_shutdown);
    if let Ok(mut s) = manager.status.lock() {
        *s = CaptureStatus::Idle;
    }
    if let Ok(mut npf) = manager.needs_post_finalize.lock() {
        *npf = false;
    }

    // Guard on size to avoid clobbering anything FFmpeg may have managed to
    // write before dying. Anything under one fMP4 fragment header is unusable.
    if let Some(path) = touched_path {
        if let Ok(meta) = std::fs::metadata(&path) {
            if meta.len() < MIN_USEFUL_MP4_BYTES {
                let _ = std::fs::remove_file(&path);
                log::info!(
                    "rollback_startup: removed empty MP4 stub at {path:?} after failed startup"
                );
            }
        }
    }
}

/// Stop the current live capture session.
///
/// Signals FFmpeg to exit gracefully — SIGTERM on Unix, `q` on stdin on
/// Windows — so the MP4 muxer writes its trailing moov atom and the
/// `+faststart` second pass relocates moov to the front. Falls back to
/// SIGKILL after the 10 s timeout. Then joins the session's segments, if a
/// reconnect produced more than one, back into the project's video path.
///
/// **Idempotent**: returns `Ok("")` if no capture is running, so callers
/// can invoke this unconditionally on project close / open without
/// having to first ask "is anything running?". The frontend used to gate
/// this call on its own `status` field, which got out of sync (HMR,
/// store reset, window reload) and left orphaned FFmpeg children
/// writing segments forever — the symptom that surfaced as
/// "VideoPanel: video error 4" on the next project open.
///
/// Tears the whole session down, HLS server and scratch dir included. They
/// used to be kept "for DVR after recording ends", but every caller resets the
/// frontend's live state right after stopping, so nothing ever played them —
/// while the server kept serving, the scratch dir kept every segment, and the
/// proxy kept the harvested cookies in memory until the next capture.
///
/// Returns the path to the completed recording file, or `""` when there
/// was nothing to stop. Runs on the blocking pool: the graceful stop waits up
/// to 10 s, and the remux and join are proportional to the recording's size.
#[tauri::command]
#[specta]
pub async fn stop_live_capture(app: tauri::AppHandle) -> AppResult<String> {
    crate::commands::blocking::run(app, |app| {
        use tauri::Manager;
        stop_capture_session(&app.state::<LiveStreamManager>())
    })
    .await
}

fn stop_capture_session(manager: &LiveStreamManager) -> AppResult<String> {
    // A start still in flight owns no process yet, so everything below would
    // find nothing to stop and report a no-op while the start carried on to
    // spawn FFmpeg behind us. Cancel it first and let it roll back.
    manager.cancel_startup_and_wait();

    if matches!(*lock(&manager.status, "status")?, CaptureStatus::Starting) {
        return Err(AppError::Internal(
            "Capture startup cancellation is still pending".into(),
        ));
    }
    let _io = lock(&manager.recording_io, "recording_io")?;
    let recording_path = lock(&manager.current_recording_path, "recording_path")?.clone();
    let has_chain = lock(&manager.segment_chain, "segment_chain")?.is_some();
    if recording_path.is_none() && !has_chain {
        log::debug!("stop_live_capture called with no active session — treating as no-op");
        return Ok(String::new());
    }

    *lock(&manager.status, "status")? = CaptureStatus::Stopping;
    // The children are about to be gone; a stale record would make the next
    // launch signal whatever the OS has since given those PIDs to.
    clear_live_pid_record();

    // Snapshot whether the session needs a post-finalize remux to put
    // moov at the front of the MP4. See `LiveStreamManager::needs_post_finalize`.
    let mut needs_post = *lock(&manager.needs_post_finalize, "needs_post_finalize")?;

    let child = lock(&manager.process, "process")?.take();
    if let Some(mut child) = child {
        // Stop the atexit hook from double-killing a child that is already
        // being wound down via this graceful path.
        DBP_FFMPEG_PID.store(0, Ordering::SeqCst);
        log::info!("Sending graceful shutdown signal to FFmpeg...");
        let shutdown_result = shutdown_ffmpeg_with_grace(&mut child, CAPTURE_STOP_TIMEOUT);

        // Run the moov-relocation remux when either:
        //   - the session was a device (tee) recording, whose MP4 is
        //     moov-at-end after a graceful close (FFmpeg's MP4 muxer
        //     without `+faststart` writes moov at the end and doesn't do
        //     a seek-back pass), OR
        //   - we SIGKILLed FFmpeg mid-shutdown on the network path, so
        //     its own `+faststart` pass didn't get to finish.
        needs_post = should_finalize_after_shutdown(shutdown_result, needs_post);
        *lock(&manager.needs_post_finalize, "needs_post_finalize")? = needs_post;
    }

    // The session is over: its server, its scratch dir, its token and the
    // credentials its proxy was holding.
    stop_hls_server(&manager.server_shutdown);
    if let Some(dir) = lock(&manager.current_hls_dir, "hls_dir")?.take() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    *lock(&manager.hls_token, "hls_token")? = None;
    *lock(&manager.proxy_params, "proxy_params")? = None;
    lock(&manager.stderr_tail, "stderr_tail")?.clear();
    // Retain the paths on failure. A repeated stop retries finalization
    // without signaling a dead process or losing the recording chain.
    if needs_post {
        if let Some(path) = &recording_path {
            finalize_mp4_faststart(path)
                .map_err(|error| AppError::Io(format!("{path}: {error}")))?;
        }
        *lock(&manager.needs_post_finalize, "needs_post_finalize")? = false;
    }
    let mut chain = lock(&manager.segment_chain, "segment_chain")?;
    let primary = chain
        .as_ref()
        .map(|chain| chain.primary().to_owned())
        .or(recording_path)
        .unwrap_or_default();
    if let Some(recording) = chain.as_ref() {
        let paths = recording.parts.join("\n");
        if recording
            .parts
            .iter()
            .any(|part| !is_useful_recording(std::fs::metadata(part).ok().map(|m| m.len())))
        {
            return Err(AppError::Io(format!(
                "Recording part missing or incomplete:\n{paths}"
            )));
        }
        join_segments(&primary, &recording.parts)
            .map_err(|error| AppError::Io(format!("{error}\n{paths}")))?;
    }
    *chain = None;
    drop(chain);
    *lock(&manager.current_recording_path, "recording_path")? = None;
    *lock(&manager.session_encoder, "session_encoder")? = None;
    *lock(&manager.status, "status")? = CaptureStatus::Idle;
    log::info!("Live capture stopped. Recording saved to: {primary}");
    Ok(primary)
}

/// Remux an MP4 in place with `+faststart` so the moov atom ends up at the
/// front of the file. Used as a crash-recovery / SIGKILL-fallback step:
/// FFmpeg's MP4 muxer normally runs the faststart pass on graceful exit,
/// but if it was killed mid-pass (or if a legacy fragmented-MP4 file is
/// hanging around from an older session), this is how we make the file
/// playable for WebKit and standard media players.
///
/// The source is replaced in place via a sibling temp file and atomic
/// rename, so any concurrent reader either sees the old file or the new
/// finalized one — never a half-written copy.
///
/// The input does not need to be fragmented; `-c copy -movflags +faststart`
/// works on any well-formed MP4.
fn finalize_mp4_faststart(path: &str) -> AppResult<()> {
    let ffmpeg = get_ffmpeg_path()?;
    let src = PathBuf::from(path);

    // `.finalizing.mp4` sibling: same directory (important — rename across
    // volumes would copy + delete, defeating atomicity). Filename kept
    // deterministic so a retry cleans up the previous attempt.
    let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("live");
    let tmp = src.with_file_name(format!("{stem}.finalizing.mp4"));
    let _ = std::fs::remove_file(&tmp); // clear leftover from a previous failed run

    let mut cmd = Command::new(&ffmpeg);
    cmd.arg("-nostdin") // don't probe the (null) stdin for control input
        .arg("-y")
        .arg("-hide_banner")
        .args(["-loglevel", "error"])
        .arg("-i")
        .arg(&src)
        .args(["-map", "0", "-c", "copy", "-movflags", "+faststart"])
        .arg(&tmp)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    crate::utils::process::tie_to_host(&mut cmd);

    let output = cmd.output().map_err(|e| {
        AppError::Internal(format!("Failed to spawn ffmpeg for MP4 finalization: {e}"))
    })?;

    if !output.status.success() {
        let _ = std::fs::remove_file(&tmp);
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::Internal(format!(
            "ffmpeg remux exited with {}: {}",
            output.status,
            stderr.trim(),
        )));
    }

    // Replace the fragmented file with the finalized one. `rename` on the
    // same filesystem is atomic on both POSIX and Windows (post-Vista).
    std::fs::rename(&tmp, &src).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        AppError::Internal(format!("Failed to replace finalized MP4: {e}"))
    })?;

    log::info!("Finalized MP4 (moov-at-front): {}", src.display());
    Ok(())
}

// ============================================================================
// Watchdog
// ============================================================================

/// Event the frontend reconnects on: FFmpeg died while recording.
const CAPTURE_INTERRUPTED_EVENT: &str = "live-capture-interrupted";

/// Event for a source that ended on its own (FFmpeg exited 0). Not a failure,
/// and not something to reconnect to: the broadcaster stopped.
const CAPTURE_ENDED_EVENT: &str = "live-capture-ended";

/// Spawns a background thread that monitors the FFmpeg process.
///
/// When FFmpeg exits on its own (not through a stop), the watchdog:
///   1. Holds new starts off by setting `Stopping`, so a reconnect cannot
///      begin while the recording is still being repaired.
///   2. Deletes the file outright if it's below `MIN_USEFUL_MP4_BYTES`
///      (a moov-less stub from a crash before the first keyframe), or, after a
///      crash, runs `finalize_mp4_faststart` — FFmpeg's own `+faststart` pass
///      almost certainly didn't run, so the MP4 may be moov-at-end
///      (recoverable) or truncated (not).
///   3. Only then tells the frontend: `live-capture-interrupted` with a stderr
///      summary after a crash, `live-capture-ended` after a clean exit.
///
/// The order matters. The event used to go out first and the remux second,
/// while the frontend reconnected after one second — against a remux that
/// takes far longer on a long recording, and on the same file.
///
/// A clean exit (`exit_status.success()` — the source reached its end) used to
/// raise `live-capture-interrupted` as well, so a broadcast that simply ended
/// was "reconnected" to. FFmpeg already ran its own faststart pass there; the
/// watchdog leaves the file alone.
fn spawn_watchdog(
    process: Arc<Mutex<Option<Child>>>,
    status: Arc<Mutex<CaptureStatus>>,
    current_recording_path: Arc<Mutex<Option<String>>>,
    stderr_tail: StderrRing,
    recording_io: Arc<Mutex<()>>,
    app: tauri::AppHandle,
) {
    thread::spawn(move || {
        loop {
            thread::sleep(Duration::from_secs(2));

            let mut proc_guard = match process.lock() {
                Ok(g) => g,
                Err(_) => break,
            };

            let child = match proc_guard.as_mut() {
                Some(c) => c,
                None => break, // Process was taken (stopped normally)
            };

            match child.try_wait() {
                Ok(Some(exit_status)) => {
                    // Child is gone — no need for the atexit hook to chase it.
                    DBP_FFMPEG_PID.store(0, Ordering::SeqCst);
                    *proc_guard = None;
                    drop(proc_guard);

                    let is_stopping = status
                        .lock()
                        .ok()
                        .map(|s| matches!(*s, CaptureStatus::Stopping))
                        .unwrap_or(false);
                    if is_stopping {
                        // A stop is under way; the file is its to finish.
                        break;
                    }
                    if let Ok(mut s) = status.lock() {
                        *s = CaptureStatus::Stopping;
                    }

                    {
                        let _io = recording_io.lock();
                        // Snapshot the recording path AND clear it in one
                        // critical section so that any concurrent stop sees no
                        // active process to wind down.
                        let recording = current_recording_path
                            .lock()
                            .ok()
                            .and_then(|mut path| path.take());
                        let Some(path) = recording else {
                            // A stop got here first and has already finished
                            // the session; there is nothing to report.
                            break;
                        };
                        repair_after_unexpected_exit(&path, exit_status.success());
                    }

                    use tauri::Emitter;
                    if exit_status.success() {
                        log::info!("Live source ended; FFmpeg exited cleanly");
                        if let Ok(mut s) = status.lock() {
                            *s = CaptureStatus::Idle;
                        }
                        let _ = app.emit(CAPTURE_ENDED_EVENT, ());
                    } else {
                        let tail = summarize_stderr(&stderr_tail);
                        let msg = if tail.is_empty() {
                            format!("FFmpeg exited unexpectedly (status: {exit_status})")
                        } else {
                            format!("FFmpeg exited unexpectedly (status: {exit_status}): {tail}")
                        };
                        log::error!("{msg}");
                        if let Ok(mut s) = status.lock() {
                            *s = CaptureStatus::Error {
                                message: msg.clone(),
                            };
                        }
                        let _ = app.emit(CAPTURE_INTERRUPTED_EVENT, &msg);
                    }
                    break;
                }
                Ok(None) => { /* still running */ }
                Err(e) => {
                    log::warn!("Watchdog: failed to check process status: {e}");
                    break;
                }
            }
        }

        log::debug!("Watchdog thread exiting");
    });
}

/// Leave a recording FFmpeg exited from on its own in the best state it can
/// be: a stub with no media is removed, a crash gets a recovery remux, and a
/// clean exit — whose own faststart pass already ran — is left alone.
fn repair_after_unexpected_exit(path: &str, clean_exit: bool) {
    let p = Path::new(path);
    if !p.exists() {
        return;
    }
    let file_len = std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
    if file_len < MIN_USEFUL_MP4_BYTES {
        // FFmpeg died before any keyframe landed. The stub is removed so the
        // project never points at a 0-byte "recording"; a reconnect reuses
        // the slot (see `claim_recording_path`).
        log::warn!(
            "Watchdog: recording {path:?} is below the useful MP4 threshold \
             ({file_len} bytes) — removing the empty stub"
        );
        let _ = std::fs::remove_file(p);
    } else if !clean_exit {
        if let Err(e) = finalize_mp4_faststart(path) {
            log::warn!(
                "Watchdog: MP4 remux after crash failed for {path:?}: {e} (file remains as-is)"
            );
        }
    }
}

// ============================================================================
// Network Stream Preview
// ============================================================================
//
// Lightweight FFmpeg pipeline that lets the user see what they're about
// to record BEFORE the real capture starts. Reuses the HLS server +
// hls.js path already wired up for the main recording UI; the only
// differences are:
//   1. No MP4 output — preview is HLS-only, so cancelling costs nothing
//      on disk beyond the live segment ring.
//   2. Small rolling segment list (`hls_list_size=3 +delete_segments`)
//      so prolonged previewing doesn't blow up the temp dir.
//   3. Audio dropped (`-an`) — preview latency matters more than sound,
//      and a missing audio track on the source would otherwise need
//      transcoding setup.
//   4. Separate state from `LiveStreamManager`, so a user can preview a
//      different URL while another capture is running (different
//      ports, different temp dirs).

/// Returned by `start_network_preview` so the frontend can hand the HLS
/// URL to hls.js. Mirrors `LiveCaptureSession` minus the recording_path.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NetworkPreviewSession {
    pub hls_url: String,
}

/// Tauri-managed state for the network-stream preview pipeline.
///
/// Holds a single FFmpeg child + its HLS server + scratch dir. Calling
/// `start_network_preview` while a previous preview is running tears
/// the old one down first — there's only ever one preview at a time
/// (the dialog only shows one preview at a time).
pub struct LivePreviewManager {
    process: Arc<Mutex<Option<Child>>>,
    current_hls_dir: Arc<Mutex<Option<PathBuf>>>,
    /// Stop signal of the running preview server; see
    /// [`LiveStreamManager`]'s field of the same name.
    server_shutdown: Arc<Mutex<Option<ShutdownSignal>>>,
    hls_token: Arc<Mutex<Option<String>>>,
    stderr_tail: StderrRing,
    /// The preview's HLS server used to be started with this hard-wired to
    /// `None`, so it could never serve `/proxy_playlist.m3u8` — the preview
    /// fetched remote playlists directly while the capture of the same URL
    /// went through the proxy. Same field, same meaning as on
    /// [`LiveStreamManager`]; `resolve_network_source` fills both.
    proxy_params: Arc<Mutex<Option<ProxyParams>>>,
}

impl Default for LivePreviewManager {
    fn default() -> Self {
        Self::new()
    }
}

impl LivePreviewManager {
    pub fn new() -> Self {
        Self {
            process: Arc::new(Mutex::new(None)),
            current_hls_dir: Arc::new(Mutex::new(None)),
            server_shutdown: Arc::new(Mutex::new(None)),
            hls_token: Arc::new(Mutex::new(None)),
            stderr_tail: Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_RING_CAPACITY))),
            proxy_params: Arc::new(Mutex::new(None)),
        }
    }

    /// Stop the preview process and tear down its HLS scratch dir.
    /// Best-effort — used on app shutdown and on cancellation.
    ///
    /// Uses `shutdown_ffmpeg_with_grace` with a short timeout so the
    /// FFmpeg child gets a chance to flush stderr (useful when the
    /// preview itself surfaced an error message we want to see in
    /// logs). No MP4 to finalize here — the preview is HLS-only — so
    /// the grace is purely about clean process teardown.
    pub fn force_stop(&self) {
        DBP_PREVIEW_PID.store(0, Ordering::SeqCst);
        stop_hls_server(&self.server_shutdown);
        if let Ok(mut process) = self.process.lock() {
            if let Some(mut child) = process.take() {
                shutdown_ffmpeg_with_grace(&mut child, PREVIEW_STOP_TIMEOUT);
            }
        }
        if let Ok(mut hls_dir) = self.current_hls_dir.lock() {
            if let Some(dir) = hls_dir.take() {
                let _ = std::fs::remove_dir_all(&dir);
            }
        }
        if let Ok(mut token) = self.hls_token.lock() {
            *token = None;
        }
        if let Ok(mut tail) = self.stderr_tail.lock() {
            tail.clear();
        }
        // The params hold the session's remote URL and whatever headers were
        // harvested for it, cookies included. The session is over.
        if let Ok(mut proxy) = self.proxy_params.lock() {
            *proxy = None;
        }
    }
}

/// Start a network-stream preview. Spins up FFmpeg in HLS-only mode and
/// returns a local URL the frontend can play through hls.js.
///
/// If a preview is already running, this stops it first — the dialog UI
/// drives this so the user can change URLs without explicit "stop" clicks.
#[tauri::command]
#[specta]
pub async fn start_network_preview(
    url: String,
    app: tauri::AppHandle,
) -> AppResult<NetworkPreviewSession> {
    // Off the async runtime: this body resolves a YouTube link through yt-dlp
    // (a subprocess with a 20 s socket timeout), spawns FFmpeg, and then polls
    // for the first HLS segment. The dialog fires it on every debounced
    // keystroke in the URL field, so parking a tokio worker on it is the
    // hazard `commands::blocking` exists to remove.
    crate::commands::blocking::run(app, move |app| {
        use tauri::Manager;
        let manager = app.state::<LivePreviewManager>();
        // One rollback for every failure below, the way `start_live_capture`
        // does it: the scratch dir, the token and the server-shutdown flag are
        // all registered before the parts that can fail, and each `?` between
        // here and the end would otherwise leave them set.
        match start_network_preview_inner(&url, &manager) {
            Ok(session) => Ok(session),
            Err(error) => {
                log::error!("Preview startup failed: {error}");
                manager.force_stop();
                Err(error)
            }
        }
    })
    .await
}

fn start_network_preview_inner(
    url: &str,
    manager: &LivePreviewManager,
) -> AppResult<NetworkPreviewSession> {
    // Sanity check the URL has a scheme we know FFmpeg can open. We don't
    // do a full URL parse — FFmpeg surfaces a clear error on bad inputs
    // and our error path will pipe its stderr back to the dialog.
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("Preview URL must not be empty".into()));
    }
    // The same allowlist as the capture and the Web Player. The error names
    // the scheme only: the URL itself may carry credentials.
    validate_stream_url(trimmed)?;

    // Tear down any previous preview before starting fresh. Its server stops
    // on its own signal; nothing here can lower it again. (A shared flag used
    // to be raised and immediately reset, often before the old server's
    // 50 ms poll saw it — so every debounced keystroke leaked a server.)
    manager.force_stop();
    lock(&manager.stderr_tail, "preview stderr_tail")?.clear();

    let ffmpeg = get_ffmpeg_path()?;
    let (listener, port) = bind_loopback_listener()?;
    let hls_dir = scratch::create(HLS_TEMP_DIR_PREFIX)?;
    let hls_m3u8 = hls_dir.join("live.m3u8");
    let hls_seg_pattern = hls_dir.join("seg%05d.ts");
    // Registered before anything can fail, so `force_stop` on any error path
    // below removes it. It used to be registered only after a successful
    // spawn, which left the scratch dir behind whenever the spawn failed.
    *lock(&manager.current_hls_dir, "preview hls_dir")? = Some(hls_dir.clone());

    let token = uuid::Uuid::new_v4().to_string().replace('-', "");
    let hls_url = format!("http://127.0.0.1:{port}/live.m3u8?token={token}");
    *lock(&manager.hls_token, "preview token")? = Some(token.clone());

    // The same decision the capture path makes, from the same function: a
    // YouTube link is re-resolved through yt-dlp, an HLS playlist goes
    // through this session's local proxy, anything else is opened directly.
    // Previewing an input the capture would not have used is the bug this
    // shares the helper to avoid.
    //
    // `None` headers: the only tab that has any is the Web Player tab, which
    // shows the page itself instead of a preview. When it grows one, they
    // arrive here and reach the proxy through `proxy_params` below.
    let resolved = resolve_network_source(trimmed, None, port, &token)?;
    *lock(&manager.proxy_params, "preview proxy_params")? = resolved.proxy;

    // Reuse the network input-arg builder so transport flags / timeouts
    // stay consistent with the real capture path.
    let input_args = build_network_input_args(&resolved.url, &resolved.ffmpeg_headers);

    let mut cmd = Command::new(&ffmpeg);
    cmd.arg("-y");
    for arg in &input_args {
        cmd.arg(arg);
    }

    // HLS-only output. Drop audio (-an) for predictability and lower
    // CPU; remux video (-c:v copy) to avoid heavy transcoding for what
    // is meant to be a throwaway peek at the source.
    let seg_str = hls_seg_pattern.to_string_lossy().replace('\\', "/");
    let m3u8_str = hls_m3u8.to_string_lossy().replace('\\', "/");
    cmd.args([
        "-map",
        "0:v:0?",
        "-an",
        "-c:v",
        "copy",
        "-f",
        "hls",
        // 1-second segments (matches the main capture path). First-frame
        // latency for a network preview is dominated by the source's
        // own GOP — `-c:v copy` can't generate keyframes — so this is
        // mostly cosmetic for sources with frequent IDRs (RTSP cameras,
        // most CDN HLS) but reduces buffer ring overhead either way.
        "-hls_time",
        "1",
        "-hls_list_size",
        "3",
        "-hls_flags",
        "independent_segments+delete_segments+omit_endlist",
        "-hls_segment_filename",
        &seg_str,
        &m3u8_str,
    ]);

    cmd.stdin(Stdio::piped());
    cmd.stdout(Stdio::null());
    cmd.stderr(Stdio::piped());

    // Before the spawn, not after: a proxied playlist is FFmpeg's *input*, so
    // the server has to be listening by the time it opens it. The capture
    // path has always started the server first for this reason; the preview
    // could get away with starting it afterwards only while it never proxied
    // anything.
    let shutdown: ShutdownSignal = Arc::new(AtomicBool::new(false));
    *lock(&manager.server_shutdown, "preview shutdown")? = Some(Arc::clone(&shutdown));
    start_hls_server(
        listener,
        hls_dir.clone(),
        shutdown,
        Arc::clone(&manager.hls_token),
        Arc::clone(&manager.proxy_params),
    );

    log::info!("Starting FFmpeg network preview: {}", command_for_log(&cmd));

    let mut child = crate::utils::process::spawn_tied(cmd).map_err(|e| {
        log::error!("Failed to spawn preview FFmpeg: {e}");
        AppError::Internal(format!("Failed to start preview FFmpeg: {e}"))
    })?;

    DBP_PREVIEW_PID.store(child.id() as i32, Ordering::SeqCst);

    if let Some(stderr) = child.stderr.take() {
        drain_stderr(stderr, Arc::clone(&manager.stderr_tail));
    }

    let hls_dir_for_wait = hls_dir;
    *lock(&manager.process, "preview process")? = Some(child);

    // Wait for the first segment to land before returning. If FFmpeg
    // dies during startup (bad URL, unreachable host, codec mismatch),
    // wait_for_m3u8 surfaces the stderr tail so the dialog can show
    // something actionable.
    wait_for_m3u8(
        &hls_m3u8,
        &hls_dir_for_wait,
        &manager.process,
        &manager.stderr_tail,
    )?;

    log::info!("Preview started — HLS on {}", redact_url_for_log(&hls_url));

    Ok(NetworkPreviewSession { hls_url })
}

/// Stop the currently running network preview, if any. Safe to call
/// when nothing is running — returns `Ok(())` either way.
#[tauri::command]
#[specta]
pub async fn stop_network_preview(app: tauri::AppHandle) -> AppResult<()> {
    // `force_stop` waits out FFmpeg's graceful exit, and the preview dialog
    // calls this before every restart — the same debounced path as
    // `start_network_preview`, so it stays off the runtime too.
    crate::commands::blocking::run(app, |app| {
        use tauri::Manager;
        app.state::<LivePreviewManager>().force_stop();
        Ok(())
    })
    .await
}

// ============================================================================
// Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    /// The one decision the capture path and the preview path now share.
    ///
    /// They used to make it separately, and the preview's copy said "open the
    /// URL directly, no proxy, ever" — so the same link could preview one way
    /// and record another. These pin what each kind of URL resolves to; the
    /// YouTube branch shells out to yt-dlp and is left to the integration
    /// path.
    #[test]
    fn an_hls_playlist_resolves_to_this_session_s_proxy() {
        let mut headers = HashMap::new();
        headers.insert("Cookie".to_string(), "session=abc".to_string());

        let resolved = resolve_network_source(
            "https://cdn.example.test/live/index.m3u8?auth=xyz",
            Some(&headers),
            45123,
            "tok3n",
        )
        .expect("a playlist URL resolves");

        assert_eq!(
            resolved.url, "http://127.0.0.1:45123/proxy_playlist.m3u8?token=tok3n",
            "FFmpeg must open the local proxy, not the remote playlist"
        );
        let proxy = resolved.proxy.expect("the server needs the proxy params");
        assert_eq!(
            proxy.remote_url,
            "https://cdn.example.test/live/index.m3u8?auth=xyz"
        );
        assert_eq!(
            proxy.headers.get("Cookie").map(String::as_str),
            Some("session=abc")
        );
        assert_eq!(proxy.port, 45123);
        assert_eq!(proxy.token, "tok3n");
    }

    #[test]
    fn a_non_playlist_url_is_opened_directly() {
        let resolved = resolve_network_source("rtsp://camera.local/stream", None, 45123, "tok3n")
            .expect("an RTSP URL resolves");

        assert_eq!(resolved.url, "rtsp://camera.local/stream");
        assert!(
            resolved.proxy.is_none(),
            "nothing to proxy: FFmpeg's RTSP demuxer fetches its own data"
        );
    }

    #[test]
    fn missing_headers_become_an_empty_map_not_a_refusal() {
        // The network tab has no headers to offer; only the Web Player flow
        // harvests any. That must not stop the playlist going through the
        // proxy, which is also what rewrites relative segment URLs.
        let proxy = resolve_network_source("https://cdn.example.test/a.m3u8", None, 1, "t")
            .expect("resolves")
            .proxy
            .expect("still proxied");
        assert!(proxy.headers.is_empty());
    }

    #[test]
    fn stopping_a_session_drops_its_harvested_headers() {
        // `ProxyParams.headers` is where the Cookie / Authorization the Web
        // Player harvested lives. Once the session is over, holding them is
        // all cost and no use.
        let params = ProxyParams::new(
            "https://cdn.example.test/live.m3u8".into(),
            HashMap::from([("Cookie".to_string(), "session=abc".to_string())]),
            1,
            "t".into(),
        )
        .expect("client builds");

        let capture = LiveStreamManager::new();
        *capture.proxy_params.lock().unwrap() = Some(params.clone());
        capture.force_stop();
        assert!(capture.proxy_params.lock().unwrap().is_none());

        let preview = LivePreviewManager::new();
        *preview.proxy_params.lock().unwrap() = Some(params);
        preview.force_stop();
        assert!(preview.proxy_params.lock().unwrap().is_none());
    }

    #[test]
    fn the_bound_listener_keeps_its_port() {
        // The port is handed to the server still bound: nothing else can take
        // it in between, which is what the old probe-and-release allowed.
        let (listener, port) = bind_loopback_listener().expect("bind");
        assert!(port > 0);
        assert!(
            TcpListener::bind(format!("127.0.0.1:{port}")).is_err(),
            "the port must still be ours"
        );
        drop(listener);
    }

    #[test]
    fn failed_live_attempt_removes_partial_files_but_keeps_session_identity() {
        let manager = LiveStreamManager::new();
        let base = std::env::temp_dir().join(format!(
            "dbp_live_retry_test_{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&base).unwrap();
        let output = base.join("capture.mp4");
        let hls_dir = base.join("hls");
        std::fs::create_dir_all(&hls_dir).unwrap();
        std::fs::write(&output, b"partial mp4").unwrap();
        std::fs::write(hls_dir.join("live.m3u8"), b"partial playlist").unwrap();
        std::fs::write(hls_dir.join("seg00000.ts"), b"partial segment").unwrap();

        *manager.current_recording_path.lock().unwrap() =
            Some(output.to_string_lossy().to_string());
        *manager.current_hls_dir.lock().unwrap() = Some(hls_dir.clone());
        *manager.hls_token.lock().unwrap() = Some("stable-token".into());
        manager
            .stderr_tail
            .lock()
            .unwrap()
            .push_back("old failure".into());

        cleanup_failed_live_attempt(&manager, &hls_dir, &output.to_string_lossy());

        assert!(!output.exists());
        assert_eq!(std::fs::read_dir(&hls_dir).unwrap().count(), 0);
        assert!(manager.process.lock().unwrap().is_none());
        assert!(manager.stderr_tail.lock().unwrap().is_empty());
        assert_eq!(
            manager.hls_token.lock().unwrap().as_deref(),
            Some("stable-token")
        );
        assert_eq!(
            manager.current_hls_dir.lock().unwrap().as_ref(),
            Some(&hls_dir)
        );

        let _ = std::fs::remove_dir_all(base);
    }

    /// Sizes for [`claim_recording_path`]: a map from path to length.
    fn sizes(files: &[(&str, u64)]) -> impl Fn(&str) -> Option<u64> {
        let files: HashMap<String, u64> = files.iter().map(|(p, l)| (p.to_string(), *l)).collect();
        move |path| files.get(path).copied()
    }

    const BIG: u64 = MIN_USEFUL_MP4_BYTES * 10;

    #[test]
    fn a_first_start_records_to_the_requested_path() {
        let mut chain = None;
        let claimed = claim_recording_path(&mut chain, "/p/live.mp4", sizes(&[])).unwrap();
        assert_eq!(claimed, ("/p/live.mp4".to_string(), false));
        assert_eq!(chain.unwrap().parts, vec!["/p/live.mp4"]);
    }

    #[test]
    fn a_start_never_overwrites_an_existing_recording() {
        let mut chain = None;
        let error = claim_recording_path(&mut chain, "/p/live.mp4", sizes(&[("/p/live.mp4", BIG)]))
            .unwrap_err();
        assert!(matches!(error, AppError::Validation(_)));
        assert!(chain.is_none());
    }

    #[test]
    fn a_reconnect_records_the_next_segment_instead_of_reopening_the_first() {
        // The regression: the frontend reconnects with the original path, and
        // FFmpeg reopened it with `-y` — truncating the whole recording.
        let mut chain = None;
        claim_recording_path(&mut chain, "/p/live.mp4", sizes(&[])).unwrap();
        let on_disk = sizes(&[("/p/live.mp4", BIG)]);
        let (path, reconnecting) =
            claim_recording_path(&mut chain, "/p/live.mp4", &on_disk).unwrap();
        assert!(reconnecting);
        assert_eq!(path, "/p/live_part2.mp4");

        // The frontend then holds the part's path; a second drop continues.
        let on_disk = sizes(&[("/p/live.mp4", BIG), ("/p/live_part2.mp4", BIG)]);
        let (path, _) = claim_recording_path(&mut chain, "/p/live_part2.mp4", &on_disk).unwrap();
        assert_eq!(path, "/p/live_part3.mp4");
        assert_eq!(
            chain.unwrap().parts,
            vec!["/p/live.mp4", "/p/live_part2.mp4", "/p/live_part3.mp4"]
        );
    }

    #[test]
    fn a_failed_reconnect_does_not_leave_a_gap_in_the_numbering() {
        let mut chain = Some(SegmentChain {
            parts: vec!["/p/live.mp4".into(), "/p/live_part2.mp4".into()],
        });
        // part2 never got past startup; its attempt deleted it.
        let (path, _) =
            claim_recording_path(&mut chain, "/p/live.mp4", sizes(&[("/p/live.mp4", BIG)]))
                .unwrap();
        assert_eq!(path, "/p/live_part2.mp4");
        assert_eq!(chain.unwrap().parts.len(), 2);
    }

    #[test]
    fn a_first_segment_that_never_got_a_keyframe_is_reused() {
        let mut chain = Some(SegmentChain {
            parts: vec!["/p/live.mp4".into()],
        });
        let (path, reconnecting) =
            claim_recording_path(&mut chain, "/p/live.mp4", sizes(&[("/p/live.mp4", 10)])).unwrap();
        assert_eq!((path.as_str(), reconnecting), ("/p/live.mp4", true));
    }

    #[test]
    fn part_names_skip_files_already_on_disk() {
        let taken = ["/p/live_part2.mp4"];
        assert_eq!(
            next_part_path("/p/live.mp4", 2, |p| taken.contains(&p)),
            "/p/live_part3.mp4"
        );
    }

    /// Write a short H.264 MP4 with the real FFmpeg, or `None` without one.
    fn tiny_mp4(path: &Path, seconds: &str) -> Option<()> {
        let ffmpeg = get_ffmpeg_path().ok()?;
        let status = Command::new(ffmpeg)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
            ])
            .arg(format!("testsrc=size=320x240:rate=25:duration={seconds}"))
            .args([
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
            ])
            .arg(path)
            .stdin(Stdio::null())
            .status()
            .ok()?;
        status.success().then_some(())
    }

    #[test]
    fn stopping_joins_a_reconnected_session_back_into_the_project_video() {
        let dir = tempfile::tempdir().expect("tempdir");
        let primary = dir.path().join("live.mp4");
        let part2 = dir.path().join("live_part2.mp4");
        if tiny_mp4(&primary, "2").is_none() || tiny_mp4(&part2, "2").is_none() {
            eprintln!("skipped: no FFmpeg with libx264 available");
            return;
        }
        let primary_len = std::fs::metadata(&primary).unwrap().len();
        assert!(
            primary_len >= MIN_USEFUL_MP4_BYTES,
            "the fixture must count as a usable recording"
        );

        let manager = LiveStreamManager::new();
        *manager.segment_chain.lock().unwrap() = Some(SegmentChain {
            parts: vec![
                primary.to_string_lossy().into_owned(),
                part2.to_string_lossy().into_owned(),
            ],
        });

        let parts = manager.segment_chain.lock().unwrap().clone().unwrap().parts;
        let elapsed = previous_duration(&get_ffmpeg_path().unwrap(), &parts).unwrap();
        assert!((elapsed - 2.0).abs() < 0.1);
        // Fail publication without damaging either part. A second stop must retry.
        let blocker = dir.path().join("live.segments.txt");
        std::fs::create_dir(&blocker).unwrap();
        let error = stop_capture_session(&manager).unwrap_err().to_string();
        assert!(error.contains("live_part2.mp4") && error.contains("live.mp4"));
        assert!(part2.exists() && primary.exists());
        assert!(manager.segment_chain.lock().unwrap().is_some());
        std::fs::remove_dir(blocker).unwrap();
        let offline = dir.path().join("offline.mp4");
        std::fs::rename(&part2, &offline).unwrap();
        assert!(stop_capture_session(&manager).is_err());
        assert_eq!(std::fs::metadata(&primary).unwrap().len(), primary_len);
        std::fs::rename(&offline, &part2).unwrap();
        let saved = stop_capture_session(&manager).expect("retry");
        assert_eq!(saved, primary.to_string_lossy());
        assert!(!part2.exists(), "the joined part is removed");
        assert!(
            std::fs::metadata(&primary).unwrap().len() > primary_len,
            "the project video now holds both segments"
        );
        assert!(manager.segment_chain.lock().unwrap().is_none());
        assert!(matches!(
            *manager.status.lock().unwrap(),
            CaptureStatus::Idle
        ));
    }

    #[test]
    fn stopping_with_nothing_running_is_a_no_op() {
        let manager = LiveStreamManager::new();
        assert_eq!(stop_capture_session(&manager).unwrap(), "");
    }

    #[test]
    fn stopping_drops_the_session_credentials_and_server() {
        let manager = LiveStreamManager::new();
        let signal: ShutdownSignal = Arc::new(AtomicBool::new(false));
        *manager.server_shutdown.lock().unwrap() = Some(Arc::clone(&signal));
        *manager.current_recording_path.lock().unwrap() = Some("/nonexistent/live.mp4".into());
        *manager.hls_token.lock().unwrap() = Some("token".into());
        *manager.proxy_params.lock().unwrap() = Some(
            ProxyParams::new(
                "https://example.test/live.m3u8".into(),
                HashMap::from([("Cookie".to_string(), "session=abc".to_string())]),
                1,
                "token".into(),
            )
            .expect("client builds"),
        );

        stop_capture_session(&manager).expect("stop");

        assert!(
            signal.load(Ordering::SeqCst),
            "the HLS server is told to stop"
        );
        assert!(manager.hls_token.lock().unwrap().is_none());
        assert!(manager.proxy_params.lock().unwrap().is_none());
    }

    #[test]
    fn a_stop_during_startup_cancels_the_start_and_leaves_nothing_behind() {
        // The defect: a stop landing while a start was still resolving its
        // source found no process, reset the manager to Idle and returned —
        // and the start then went on to spawn FFmpeg and publish Running, with
        // no UI left that could stop it.
        let manager = LiveStreamManager::new();
        begin_capture_startup(&manager).expect("claim startup");
        assert!(
            !manager.startup_cancelled(),
            "a fresh start must not begin cancelled"
        );

        // A stop arrives while the start is still in flight.
        assert!(
            stop_capture_session(&manager).is_err(),
            "startup has not yet acknowledged cancellation"
        );

        assert!(
            manager.startup_cancelled(),
            "the in-flight start is told to give up"
        );
        // Every checkpoint the start would reach now refuses.
        assert!(bail_if_startup_cancelled(&manager).is_err());
        assert!(manager.process.lock().unwrap().is_none());
        assert_eq!(DBP_FFMPEG_PID.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn cancelling_a_startup_does_not_block_when_nothing_is_starting() {
        // `force_stop` runs synchronously on the macOS window-close path, so
        // the common case (nothing starting) must not wait at all.
        let manager = LiveStreamManager::new();
        let began = std::time::Instant::now();
        manager.cancel_startup_and_wait();
        assert!(began.elapsed() < STARTUP_CANCEL_TIMEOUT);
        assert!(!manager.startup_cancelled());
    }

    #[test]
    fn a_later_start_is_not_aborted_by_an_earlier_cancellation() {
        let manager = LiveStreamManager::new();
        begin_capture_startup(&manager).expect("claim startup");
        // No startup worker is running in this test, so the first stop
        // cannot confirm cancellation until we simulate rollback below.
        assert!(matches!(
            stop_capture_session(&manager),
            Err(AppError::Internal(_))
        ));
        assert!(manager.startup_cancelled());

        // Roll the manager back to Idle the way a cancelled start does, then
        // start again: the stale flag must not kill the new attempt.
        rollback_startup(&manager);
        assert_eq!(stop_capture_session(&manager).unwrap(), "");
        begin_capture_startup(&manager).expect("claim startup again");
        assert!(!manager.startup_cancelled());
        assert!(bail_if_startup_cancelled(&manager).is_ok());
    }

    #[test]
    fn a_crash_stub_is_removed_and_a_clean_exit_is_left_alone() {
        let dir = tempfile::tempdir().expect("tempdir");
        let stub = dir.path().join("stub.mp4");
        std::fs::write(&stub, b"tiny").unwrap();
        repair_after_unexpected_exit(&stub.to_string_lossy(), false);
        assert!(!stub.exists());

        let whole = dir.path().join("whole.mp4");
        std::fs::write(&whole, vec![0u8; BIG as usize]).unwrap();
        repair_after_unexpected_exit(&whole.to_string_lossy(), true);
        assert_eq!(std::fs::metadata(&whole).unwrap().len(), BIG);
    }

    #[test]
    fn a_new_server_signal_is_never_lowered_by_the_next_session() {
        let slot = Mutex::new(None);
        let first: ShutdownSignal = Arc::new(AtomicBool::new(false));
        *slot.lock().unwrap() = Some(Arc::clone(&first));
        stop_hls_server(&slot);
        *slot.lock().unwrap() = Some(Arc::new(AtomicBool::new(false)));
        assert!(
            first.load(Ordering::SeqCst),
            "the old server stays told to stop"
        );
    }

    #[test]
    fn startup_rollback_clears_all_session_owned_state() {
        let manager = LiveStreamManager::new();
        let hls_dir = std::env::temp_dir().join(format!(
            "dbp_live_rollback_test_{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&hls_dir).unwrap();

        *manager.current_hls_dir.lock().unwrap() = Some(hls_dir.clone());
        *manager.hls_token.lock().unwrap() = Some("token".into());
        *manager.proxy_params.lock().unwrap() = Some(
            ProxyParams::new(
                "https://example.test/live.m3u8".into(),
                HashMap::new(),
                1234,
                "token".into(),
            )
            .expect("client builds"),
        );
        manager
            .stderr_tail
            .lock()
            .unwrap()
            .push_back("error".into());
        *manager.status.lock().unwrap() = CaptureStatus::Starting;

        rollback_startup(&manager);

        assert!(!hls_dir.exists());
        assert!(manager.current_hls_dir.lock().unwrap().is_none());
        assert!(manager.hls_token.lock().unwrap().is_none());
        assert!(manager.proxy_params.lock().unwrap().is_none());
        assert!(manager.stderr_tail.lock().unwrap().is_empty());
        assert!(matches!(
            *manager.status.lock().unwrap(),
            CaptureStatus::Idle
        ));
    }

    #[test]
    fn test_build_device_input_args() {
        let (args, _audio_map) = build_device_input_args("0");
        assert!(!args.is_empty());
        // Should contain the device format for the current platform
        #[cfg(target_os = "macos")]
        assert!(args.contains(&"avfoundation".to_string()));
        #[cfg(target_os = "windows")]
        assert!(args.contains(&"dshow".to_string()));
        #[cfg(target_os = "linux")]
        assert!(args.contains(&"v4l2".to_string()));
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn test_build_device_input_args_macos_appends_default_audio() {
        // The combined `V:default` form is what lets us capture the
        // system microphone without a separate input. If this drifts
        // back to a video-only `-i N`, the recording loses audio
        // silently (the `?` on -map 0:a:0 swallows the missing stream).
        let (args, audio_map) = build_device_input_args("1");
        assert!(args.contains(&"1:default".to_string()));
        assert_eq!(audio_map.as_deref(), Some("0:a:0?"));
    }

    #[test]
    fn linux_device_capture_adds_pulse_only_when_ffmpeg_has_it() {
        // v4l2 is video-only, so audio is a second input — map index 1.
        let (args, audio_map) = ffmpeg::linux_device_input_args("/dev/video0", true);
        assert!(args.contains(&"pulse".to_string()));
        assert_eq!(audio_map.as_deref(), Some("1:a:0?"));

        // The bundled FFmpeg has no pulse input; asking for one failed every
        // Linux device capture at startup.
        let (args, audio_map) = ffmpeg::linux_device_input_args("/dev/video0", false);
        assert!(!args.contains(&"pulse".to_string()));
        assert_eq!(audio_map, None);
        assert_eq!(args.last().map(String::as_str), Some("/dev/video0"));
    }

    #[test]
    fn detects_an_input_device_in_ffmpeg_devices_output() {
        let listing = "Devices:\n D. = Demuxing supported\n .E = Muxing supported\n ---\n \
                       D  lavfi           Libavfilter virtual input device\n \
                        E sdl,sdl2        SDL2 output device\n \
                       D  v4l2            Video4Linux2 device grab\n";
        assert!(ffmpeg::lists_input_device(listing, "v4l2"));
        assert!(!ffmpeg::lists_input_device(listing, "pulse"));
        assert!(
            !ffmpeg::lists_input_device(listing, "sdl,sdl2"),
            "output-only"
        );

        let with_pulse = format!("{listing} DE pulse           Pulse audio output\n");
        assert!(ffmpeg::lists_input_device(&with_pulse, "pulse"));
    }

    #[test]
    fn parses_ffmpeg_5_dshow_listing_with_type_suffixes() {
        // FFmpeg 5+ (the bundled 9.0 included): no section headers, a type
        // suffix on every device, and moniker lines to skip.
        let stderr = r#"[dshow @ 000001] "Integrated Camera" (video)
[dshow @ 000001]   Alternative name "@device_pnp_\\?\usb#vid_04f2"
[dshow @ 000001] "OBS Virtual Camera" (none)
[dshow @ 000001] "USB Capture HDMI" (audio, video)
[dshow @ 000001] "Microphone Array (Realtek(R) Audio)" (audio)
[dshow @ 000001]   Alternative name "@device_cm_{33D9A762}\wave_{1234}"
dummy: Immediate exit requested"#;
        let devices = ffmpeg::parse_dshow_devices(stderr);
        assert_eq!(
            devices,
            vec![
                ("Integrated Camera".to_string(), ffmpeg::DshowKind::Video),
                ("USB Capture HDMI".to_string(), ffmpeg::DshowKind::Both),
                (
                    "Microphone Array (Realtek(R) Audio)".to_string(),
                    ffmpeg::DshowKind::Audio
                ),
            ]
        );
    }

    #[test]
    fn parses_the_older_sectioned_dshow_listing() {
        let stderr = r#"[dshow @ 02] DirectShow video devices (some may be both video and audio devices)
[dshow @ 02]  "Integrated Camera"
[dshow @ 02]     Alternative name "@device_pnp_x"
[dshow @ 02] DirectShow audio devices
[dshow @ 02]  "Microphone (USB)"
[dshow @ 02]     Alternative name "@device_cm_y""#;
        let devices = ffmpeg::parse_dshow_devices(stderr);
        assert_eq!(
            devices,
            vec![
                ("Integrated Camera".to_string(), ffmpeg::DshowKind::Video),
                ("Microphone (USB)".to_string(), ffmpeg::DshowKind::Audio),
            ]
        );
    }

    #[test]
    fn test_build_network_input_args_rtsp() {
        let args = build_network_input_args("rtsp://camera.local/stream", &HashMap::new());
        assert!(
            args.contains(&"tcp".to_string()),
            "RTSP should use TCP transport"
        );
        assert!(args.contains(&"rtsp://camera.local/stream".to_string()));
        assert!(
            args.contains(&"-timeout".to_string()) && !args.contains(&"-stimeout".to_string()),
            "FFmpeg 5 removed -stimeout; passing it fails the whole command line"
        );
    }

    #[test]
    fn rtsp_is_recognised_by_scheme_not_by_lowercase_prefix() {
        for url in ["RTSP://camera.local/stream", "rtsps://camera.local/stream"] {
            let args = build_network_input_args(url, &HashMap::new());
            assert!(
                args.contains(&"tcp".to_string()),
                "{url} takes the RTSP branch"
            );
            assert!(
                !args.contains(&"-reconnect".to_string()),
                "{url} gets no HTTP flags"
            );
        }
    }

    /// The unit tests above check which flags we emit; this asks FFmpeg itself
    /// whether it accepts them, which is how `-stimeout` got through: every
    /// assertion passed while every real RTSP capture failed to start. Skipped
    /// when no FFmpeg is installed.
    #[test]
    fn ffmpeg_accepts_the_network_input_options_we_build() {
        let Ok(ffmpeg) = get_ffmpeg_path() else {
            eprintln!("skipped: no FFmpeg available");
            return;
        };
        for url in ["rtsp://127.0.0.1:1/x", "http://127.0.0.1:1/x.m3u8"] {
            let args = build_network_input_args(url, &HashMap::new());
            let output = Command::new(&ffmpeg)
                .arg("-hide_banner")
                .args(&args)
                .args(["-t", "0", "-f", "null", "-"])
                .stdin(Stdio::null())
                .output()
                .expect("run ffmpeg");
            let stderr = String::from_utf8_lossy(&output.stderr);
            assert!(
                !stderr.contains("Unrecognized option") && !stderr.contains("Option not found"),
                "FFmpeg rejected the options built for {url}: {stderr}"
            );
        }
    }

    #[test]
    fn test_build_network_input_args_http() {
        let args = build_network_input_args("http://example.com/live.m3u8", &HashMap::new());
        assert!(
            !args.contains(&"tcp".to_string()),
            "HTTP should not force TCP transport"
        );
        assert!(args.contains(&"http://example.com/live.m3u8".to_string()));
    }

    #[test]
    fn test_build_network_input_args_has_resilience_flags() {
        // Every network source must absorb transient errors instead of
        // crashing FFmpeg — `+discardcorrupt` was the missing flag that
        // caused choppy RTSP feeds to terminate the process and trigger
        // the project-wide reconnect.
        for url in [
            "rtsp://camera.local/stream",
            "rtmp://stream.example.com/live",
            "http://example.com/playlist.m3u8",
            "https://cdn.example.com/playlist.m3u8",
        ] {
            let args = build_network_input_args(url, &HashMap::new());
            let joined = args.join(" ");
            assert!(
                joined.contains("+genpts+discardcorrupt"),
                "{url}: missing -fflags resilience"
            );
            assert!(
                joined.contains("ignore_err"),
                "{url}: missing -err_detect ignore_err"
            );
        }
    }

    #[test]
    fn test_build_network_input_args_http_uses_avio_reconnect() {
        // HTTP / RTMP / HLS go through avio which supports input-side
        // reconnect — without this, brief 5xx blips kill the demuxer and
        // surface as full project-level reconnects.
        let args = build_network_input_args("http://example.com/live.m3u8", &HashMap::new());
        let joined = args.join(" ");
        assert!(joined.contains("-reconnect 1"));
        assert!(joined.contains("-reconnect_streamed 1"));
        // Regression: `-reconnect_at_eof` makes FFmpeg spin forever
        // re-fetching short HLS master playlists (each ends in EOF by
        // design). The full reasoning lives in build_network_input_args.
        assert!(!joined.contains("-reconnect_at_eof"));
    }

    #[test]
    fn test_build_network_input_args_rtsp_skips_avio_reconnect() {
        // RTSP's demuxer doesn't honour the avio reconnect flags. Adding
        // them would be silently ignored at best, or confuse parsing at
        // worst — keep the RTSP branch clean.
        let args = build_network_input_args("rtsp://camera.local/stream", &HashMap::new());
        assert!(!args.contains(&"-reconnect".to_string()));
    }

    #[test]
    fn test_build_network_input_args_http_emits_headers() {
        // User-Agent and Referer get their own FFmpeg options because
        // some servers (Akamai-fronted sports CDNs in particular) reject
        // the request before reaching the generic `-headers` blob if the
        // UA looks like FFmpeg's default. Other headers (Cookie,
        // X-Forwarded-For) ride in the -headers blob.
        let mut headers = HashMap::new();
        headers.insert("User-Agent".to_string(), "Mozilla/5.0".to_string());
        headers.insert("Referer".to_string(), "https://example.com/".to_string());
        headers.insert("Cookie".to_string(), "session=abc".to_string());

        let args = build_network_input_args("https://cdn.example.com/live.m3u8", &headers);

        // -user_agent <ua> must precede -i so it scopes to the input.
        let ua_idx = args
            .iter()
            .position(|a| a == "-user_agent")
            .expect("ua flag");
        let i_idx = args.iter().position(|a| a == "-i").expect("input flag");
        assert!(ua_idx < i_idx, "-user_agent must come before -i");
        assert_eq!(args[ua_idx + 1], "Mozilla/5.0");

        let ref_idx = args.iter().position(|a| a == "-referer").expect("referer");
        assert!(ref_idx < i_idx);
        assert_eq!(args[ref_idx + 1], "https://example.com/");

        let hdr_idx = args.iter().position(|a| a == "-headers").expect("headers");
        assert!(hdr_idx < i_idx);
        assert!(
            args[hdr_idx + 1].contains("Cookie: session=abc\r\n"),
            "headers blob must be CRLF-terminated"
        );
        // User-Agent / Referer must NOT also appear in the -headers blob —
        // duplicating them is at best wasted bytes and at worst trips
        // origin-side dedupe checks.
        assert!(!args[hdr_idx + 1].contains("User-Agent"));
        assert!(!args[hdr_idx + 1].contains("Referer"));
    }

    // ── The credential boundary ─────────────────────────────────────────
    //
    // `-headers` / `-referer` / `-user_agent` are options on the *input*, and
    // FFmpeg's HLS demuxer applies them to every resource it fetches for that
    // input. A proxied playlist can name a segment on any host, so an input
    // that reaches hosts we did not choose gets no credentials at all.
    // Measured end to end in
    // `openspec/changes/archive/2026-09-04-confine-hls-session-credentials/evidence/`.

    fn harvested_session_headers() -> HashMap<String, String> {
        HashMap::from([
            ("User-Agent".to_string(), "Mozilla/5.0".to_string()),
            (
                "Referer".to_string(),
                "https://logged-in.example/match?token=secret".to_string(),
            ),
            ("Cookie".to_string(), "SESSION=super-secret".to_string()),
            ("Authorization".to_string(), "Bearer tok123".to_string()),
        ])
    }

    #[test]
    fn ffmpeg_safe_headers_keeps_only_the_non_credential_subset() {
        let safe = ffmpeg_safe_headers(Some(&harvested_session_headers()));

        assert_eq!(
            safe.get("User-Agent").map(String::as_str),
            Some("Mozilla/5.0"),
            "content delivery varies on UA and it carries no session authority"
        );
        assert_eq!(
            safe.get("Referer").map(String::as_str),
            Some("https://logged-in.example/"),
            "reduced to its origin: the harvested value is the logged-in \
             page's full URL, which is where a token would sit"
        );
        assert!(!safe.contains_key("Cookie"));
        assert!(!safe.contains_key("Authorization"));
        assert_eq!(safe.len(), 2, "the allowlist is exactly these two");
    }

    #[test]
    fn ffmpeg_safe_headers_drops_an_unknown_header_by_default() {
        // The point of an allowlist: a header the Web Player learns to harvest
        // later must not silently join FFmpeg's command line.
        let headers = HashMap::from([("X-Session-Token".to_string(), "abc".to_string())]);
        assert!(ffmpeg_safe_headers(Some(&headers)).is_empty());
    }

    #[test]
    fn ffmpeg_safe_headers_drops_an_unparseable_referer() {
        for value in ["not a url", "/relative/path", "data:text/plain,x"] {
            let headers = HashMap::from([("Referer".to_string(), value.to_string())]);
            assert!(
                ffmpeg_safe_headers(Some(&headers)).is_empty(),
                "{value} has no origin to reduce to, so it is dropped rather \
                 than forwarded whole"
            );
        }
    }

    #[test]
    fn ffmpeg_safe_headers_keeps_a_non_default_port_in_the_referer_origin() {
        let headers = HashMap::from([(
            "Referer".to_string(),
            "https://host.example:8443/a/b?t=1".to_string(),
        )]);
        assert_eq!(
            ffmpeg_safe_headers(Some(&headers))
                .get("Referer")
                .map(String::as_str),
            Some("https://host.example:8443/")
        );
    }

    #[test]
    fn a_proxied_input_hands_ffmpeg_no_credentials() {
        let headers = harvested_session_headers();
        let resolved = resolve_network_source(
            "https://cdn.example.test/live/index.m3u8?auth=xyz",
            Some(&headers),
            45123,
            "tok3n",
        )
        .expect("a playlist URL resolves");

        // The proxy keeps the whole harvest — it is the one client confined to
        // the session's origin.
        let proxy = resolved.proxy.as_ref().expect("proxied");
        assert_eq!(
            proxy.headers.get("Cookie").map(String::as_str),
            Some("SESSION=super-secret")
        );

        let args = build_network_input_args(&resolved.url, &resolved.ffmpeg_headers);
        let argv = args.join(" ");
        assert!(
            !argv.contains("SESSION=super-secret"),
            "the session cookie must not reach FFmpeg: {argv}"
        );
        assert!(
            !argv.contains("Bearer tok123"),
            "nor an Authorization: {argv}"
        );
        assert!(
            !argv.contains("token=secret"),
            "nor the logged-in page's query string via Referer: {argv}"
        );
        assert!(
            !args.iter().any(|a| a == "-headers"),
            "nothing is left for the generic blob once credentials are gone"
        );
        let ref_idx = args.iter().position(|a| a == "-referer").expect("referer");
        assert_eq!(args[ref_idx + 1], "https://logged-in.example/");
    }

    #[test]
    fn a_direct_rtsp_input_keeps_the_full_harvest() {
        // Scoped by confine-hls-session-credentials: no playlist in between,
        // and FFmpeg's RTSP demuxer sends no HTTP headers anyway.
        let headers = harvested_session_headers();
        let resolved =
            resolve_network_source("rtsp://camera.local/stream", Some(&headers), 45123, "tok3n")
                .expect("an RTSP URL resolves");

        assert!(resolved.proxy.is_none());
        assert_eq!(
            resolved.ffmpeg_headers.get("Cookie").map(String::as_str),
            Some("SESSION=super-secret")
        );
    }

    #[test]
    fn a_direct_dash_manifest_hands_ffmpeg_no_credentials() {
        // A `.mpd` is opened directly, but it is a manifest: its `BaseURL`
        // can send FFmpeg — and whatever headers it holds — to any host.
        let headers = harvested_session_headers();
        let resolved = resolve_network_source(
            "https://site.example/live/stream.mpd",
            Some(&headers),
            45123,
            "tok3n",
        )
        .expect("a DASH URL resolves");

        assert!(resolved.proxy.is_none());
        assert_eq!(resolved.url, "https://site.example/live/stream.mpd");
        assert!(resolved
            .ffmpeg_headers
            .keys()
            .all(|k| !k.eq_ignore_ascii_case("cookie")));
    }

    #[test]
    fn test_build_network_input_args_drops_crlf_smuggling() {
        // SECURITY: every avenue an attacker has to slip CRLF into the
        // header map (User-Agent, Referer, Cookie, custom blob entries)
        // must end up dropped — otherwise the `-headers` payload would
        // smuggle additional HTTP request lines into FFmpeg's GET. The
        // smuggled key/value MUST NOT appear anywhere in the produced
        // args list.
        let mut headers = HashMap::new();
        headers.insert(
            "User-Agent".to_string(),
            "Mozilla/5.0\r\nHost: evil.example".to_string(),
        );
        headers.insert(
            "Referer".to_string(),
            "https://ok.example/\nX-Injected: 1".to_string(),
        );
        headers.insert(
            "X-Smuggle\r\nAuthorization".to_string(),
            "Bearer stolen".to_string(),
        );
        headers.insert("Cookie".to_string(), "sess=abc\r\nX-Another: 1".to_string());

        let args = build_network_input_args("https://cdn.example.com/live.m3u8", &headers);
        let joined = args.join(" ");
        // No CRLF should survive into any arg — the only `\r\n`-bearing
        // value left should be the deterministic separator between
        // legitimate header lines (none here, since every input had
        // CRLF and was dropped).
        for arg in &args {
            assert!(
                !arg.contains("Host: evil.example"),
                "smuggled UA suffix leaked into args"
            );
            assert!(
                !arg.contains("X-Injected"),
                "smuggled Referer suffix leaked into args"
            );
            assert!(!arg.contains("X-Smuggle"), "smuggled key leaked into args");
            assert!(
                !arg.contains("X-Another"),
                "smuggled Cookie suffix leaked into args"
            );
        }
        // And neither `-user_agent` nor `-referer` should be emitted
        // because both source values were rejected.
        assert!(
            !joined.contains("-user_agent"),
            "User-Agent was CRLF-tainted; flag must not be emitted"
        );
        assert!(
            !joined.contains("-referer"),
            "Referer was CRLF-tainted; flag must not be emitted"
        );
    }

    #[test]
    fn test_build_network_input_args_keeps_clean_neighbours_when_one_header_is_crlf() {
        // The CRLF guard must reject only the offending entry, not poison
        // the rest of the request — otherwise a single malicious value
        // would silently break unrelated headers (UA dropped because
        // someone smuggled into Cookie).
        let mut headers = HashMap::new();
        headers.insert("User-Agent".to_string(), "Mozilla/5.0".to_string());
        headers.insert(
            "Cookie".to_string(),
            "sess=abc\r\nX-Injected: 1".to_string(),
        );

        let args = build_network_input_args("https://cdn.example.com/live.m3u8", &headers);
        let joined = args.join(" ");
        assert!(joined.contains("Mozilla/5.0"), "clean UA must survive");
        assert!(
            !args.iter().any(|a| a.contains("X-Injected")),
            "smuggled cookie suffix must not appear in args"
        );
    }

    #[test]
    fn test_build_network_input_args_rtsp_ignores_headers() {
        // RTSP demuxer has no HTTP-header surface — passing them would
        // be silently dropped at best. Keep the RTSP branch identical
        // to the no-headers case so behaviour stays predictable.
        let mut headers = HashMap::new();
        headers.insert("User-Agent".to_string(), "Mozilla/5.0".to_string());
        let args = build_network_input_args("rtsp://camera.local/stream", &headers);
        assert!(!args.contains(&"-user_agent".to_string()));
        assert!(!args.contains(&"-headers".to_string()));
    }

    #[test]
    fn test_is_ffmpeg_progress_line_matches_progress() {
        // Real FFmpeg progress samples from the user's logs.
        assert!(is_ffmpeg_progress_line(
            "frame= 3778 fps= 33 q=-1.0 q=-1.0 size=   20224KiB time=00:02:05.86 \
             bitrate=1316.3kbits/s speed=1.06x elapsed=0:03:00.81"
        ));
        assert!(is_ffmpeg_progress_line(
            "frame= 1798 fps= 30 q=-0.0 q=-0.0 size=   15616KiB time=00:00:54.73 \
             bitrate=2375.6kbits/s speed=0.997x elapsed=0:00:54.91"
        ));
    }

    #[test]
    fn test_is_ffmpeg_progress_line_passes_real_errors_and_events() {
        // Diagnostic-relevant lines that must NOT be filtered out.
        assert!(!is_ffmpeg_progress_line(
            "[hls @ 0x...] Opening 'seg00027.ts' for writing"
        ));
        assert!(!is_ffmpeg_progress_line(
            "Exiting normally, received signal 15."
        ));
        assert!(!is_ffmpeg_progress_line(
            "[https @ 0x...] HTTP error 404 Not Found"
        ));
        assert!(!is_ffmpeg_progress_line("Conversion failed!"));
        assert!(!is_ffmpeg_progress_line(
            "[mp4 @ 0x...] Starting second pass: moving the moov atom to the beginning of the file"
        ));
    }

    #[test]
    fn test_live_stream_manager_new() {
        let manager = LiveStreamManager::new();
        let process = manager.process.lock().unwrap();
        assert!(process.is_none());
        let status = manager.status.lock().unwrap();
        assert!(matches!(*status, CaptureStatus::Idle));
    }

    #[test]
    fn capture_startup_claim_rejects_a_second_start() {
        let manager = LiveStreamManager::new();
        begin_capture_startup(&manager).expect("first startup should claim the manager");

        let error = begin_capture_startup(&manager).expect_err("second startup must be rejected");
        assert!(error.to_string().contains("already starting or running"));
    }

    #[test]
    fn shutdown_finalization_policy_covers_tee_and_forced_exit() {
        assert!(should_finalize_after_shutdown(
            ShutdownResult::Graceful,
            true
        ));
        assert!(!should_finalize_after_shutdown(
            ShutdownResult::Graceful,
            false
        ));
        assert!(should_finalize_after_shutdown(
            ShutdownResult::Forced,
            false
        ));
    }

    #[test]
    fn tee_path_escaping_keeps_the_destination_in_one_slot() {
        // The injection the escaping exists for: unescaped, FFmpeg reads
        // `a|b.mp4` as two slots and writes `b.mp4` relative to its CWD.
        assert_eq!(escape_tee_path("/tmp/a|b.mp4"), r"/tmp/a\|b.mp4");
        // An apostrophe opens a quote that would swallow the `|` separator
        // and, with it, the HLS slot — the capture then writes nothing.
        assert_eq!(escape_tee_path("/tmp/O'Brien.mp4"), r"/tmp/O\'Brien.mp4");
        // Ordinary names pass through byte for byte: spaces, brackets and
        // colons are not tee syntax in the filename position.
        assert_eq!(
            escape_tee_path("/tmp/[2026] match 1:2.mp4"),
            "/tmp/[2026] match 1:2.mp4"
        );
    }

    #[cfg(not(windows))]
    #[test]
    fn tee_path_escaping_preserves_a_unix_backslash() {
        // A backslash is an ordinary filename byte here and FFmpeg's escape
        // character there, so it has to survive as `\\` rather than be
        // rewritten into a separator.
        assert_eq!(escape_tee_path("/tmp/a\\b.mp4"), r"/tmp/a\\b.mp4");
    }

    #[cfg(windows)]
    #[test]
    fn tee_path_escaping_normalizes_windows_separators() {
        // `\` is the separator, not an escape: normalized to `/`, which
        // FFmpeg accepts, so nothing is left for the escape pass to quote.
        assert_eq!(
            escape_tee_path(r"C:\Users\bio\capture.mp4"),
            "C:/Users/bio/capture.mp4"
        );
    }

    #[test]
    fn capture_output_validation_requires_mp4_in_existing_parent() {
        let base = std::env::temp_dir().join(format!(
            "dbp_live_output_test_{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&base).unwrap();

        assert!(validate_capture_output(&base.join("capture.MP4").to_string_lossy()).is_ok());
        assert!(validate_capture_output(&base.join("capture.mov").to_string_lossy()).is_err());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn test_build_device_no_resolution_forced() {
        // Verify we don't force 1920x1080 anymore
        let (args, _) = build_device_input_args("0");
        assert!(
            !args.contains(&"1920x1080".to_string()),
            "Should not hardcode resolution — let device auto-negotiate"
        );
    }

    #[test]
    fn test_find_first_ready_segment_returns_none_for_empty_playlist() {
        let tmp =
            std::env::temp_dir().join(format!("dbp_test_empty_{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let m3u8 = tmp.join("live.m3u8");
        std::fs::write(&m3u8, "#EXTM3U\n#EXT-X-VERSION:3\n").unwrap();
        assert!(find_first_ready_segment(&m3u8, &tmp, 1).is_none());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_find_first_ready_segment_waits_for_segment_file() {
        let tmp =
            std::env::temp_dir().join(format!("dbp_test_waits_{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let m3u8 = tmp.join("live.m3u8");
        // Playlist references a segment that doesn't exist on disk yet.
        std::fs::write(&m3u8, "#EXTM3U\n#EXTINF:2.0,\nseg00000.ts\n").unwrap();
        assert!(find_first_ready_segment(&m3u8, &tmp, 1024).is_none());

        // Segment exists but below the minimum size threshold.
        std::fs::write(tmp.join("seg00000.ts"), vec![0u8; 256]).unwrap();
        assert!(find_first_ready_segment(&m3u8, &tmp, 1024).is_none());

        // Segment now meets the minimum size — function returns it.
        std::fs::write(tmp.join("seg00000.ts"), vec![0u8; 2048]).unwrap();
        let found = find_first_ready_segment(&m3u8, &tmp, 1024).expect("segment should be ready");
        assert!(found.ends_with("seg00000.ts"));
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
