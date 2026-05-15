//! Live video capture commands
//!
//! Manages FFmpeg-based live video capture from both:
//! - Local devices (USB/HDMI capture cards via avfoundation/dshow/v4l2)
//! - Network streams (RTSP/RTMP/HLS URLs)
//!
//! Architecture: FFmpeg runs as a child process producing dual output:
//! 1. High-quality recording to disk (fragmented MP4 for crash resilience)
//! 2. Low-latency MPEG-TS stream to stdout, piped through a Rust HTTP server

use crate::commands::video::get_ffmpeg_path;
use crate::error::{AppError, AppResult};
use crate::utils::path::validate_parent_path;
use crate::utils::redact::redact_url_userinfo;
#[cfg(target_os = "macos")]
use regex::Regex;
use serde::{Deserialize, Serialize};
use specta::{specta, Type};
use std::collections::VecDeque;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

/// PID of the currently running FFmpeg child, or 0 if none.
///
/// Exported with `#[no_mangle]` so the vendored `tao`'s
/// `applicationWillTerminate` callback can read it directly (see
/// `vendor/tao/src/platform_impl/macos/app_delegate.rs`) and SIGKILL the
/// child BEFORE AppKit reaches `exit()`. The atexit path is also wired
/// below as a secondary safety net — in practice, some macOS termination
/// paths skip atexit entirely (Cocoa's `_exit` fallback under shutdown
/// pressure), so the `applicationWillTerminate` hook is what reliably
/// releases the camera on Cmd+Q.
///
/// Type is `AtomicI32` for lock-free access from signal-safe contexts;
/// repr matches C `int32_t`, so the extern declaration on the tao side
/// stays ABI-compatible.
#[no_mangle]
pub static DBP_FFMPEG_PID: AtomicI32 = AtomicI32::new(0);

/// PID of the currently running preview FFmpeg child (network-stream
/// preview before the user commits to a capture), or 0 if none. Tracked
/// separately from `DBP_FFMPEG_PID` so the preview pipeline can run
/// alongside an in-progress recording without either kill stomping on
/// the other. Same atexit / `applicationWillTerminate` cleanup applies.
#[no_mangle]
pub static DBP_PREVIEW_PID: AtomicI32 = AtomicI32::new(0);

/// Maximum number of recent stderr lines retained for crash diagnostics.
const STDERR_RING_CAPACITY: usize = 200;

/// Maximum time to wait for FFmpeg to produce the first HLS segment before
/// returning an error. Device startup (avfoundation + videotoolbox init +
/// camera warm-up) can take several seconds, then the encoder still has to
/// produce a full 2-second segment before FFmpeg commits it to the playlist.
const M3U8_READY_TIMEOUT: Duration = Duration::from_secs(15);

/// Minimum size of the first HLS segment file before we consider the
/// playlist "ready". FFmpeg's HLS muxer only writes a segment's
/// `#EXTINF:` / URI pair AFTER closing the segment, so in practice the
/// file is always fully flushed by the time we see it — this threshold
/// just guards against the unlikely race of peeking mid-flush.
const MIN_SEGMENT_BYTES: u64 = 8 * 1024;

/// Chunk size used when streaming HLS responses from disk.
const STREAM_CHUNK_BYTES: usize = 64 * 1024;

/// Helper that locks a `Mutex` and converts poisoning into an `AppError`.
fn lock<'a, T>(m: &'a Mutex<T>, label: &str) -> AppResult<MutexGuard<'a, T>> {
    m.lock().map_err(|e: PoisonError<MutexGuard<'a, T>>| {
        AppError::Internal(format!("Lock poisoned ({label}): {e}"))
    })
}

/// Signal-safe atexit callback: send `SIGTERM` to the tracked FFmpeg
/// child(ren) if any are alive. Keep this body minimal — it runs in
/// libc's atexit context during process shutdown, where most
/// Rust/Tokio/Tauri machinery is either gone or unsafe to touch.
///
/// **Why SIGTERM, not SIGKILL.** FFmpeg's default signal handler treats
/// SIGTERM (and SIGINT/SIGQUIT/SIGHUP) the same as receiving `q` on
/// stdin: flush the current packet, write the trailing `moov` atom,
/// run the `+faststart` second pass, then exit. SIGKILL bypasses all
/// of that and leaves a moov-less MP4 — which is exactly the symptom
/// we kept hitting on Cmd+Q (the tao patch skips
/// `RunEvent::ExitRequested`, so this atexit is the *only* hook that
/// fires for that path).
///
/// We do NOT wait for FFmpeg to actually exit — atexit must stay fast.
/// After SIGTERM is delivered and the parent process exits, FFmpeg is
/// reparented to launchd / init and finishes its own cleanup on its
/// own. The recording file ends up properly finalized on disk.
#[cfg(unix)]
extern "C" fn kill_ffmpeg_on_exit() {
    for tracker in [&DBP_FFMPEG_PID, &DBP_PREVIEW_PID] {
        let pid = tracker.swap(0, Ordering::SeqCst);
        if pid > 0 {
            // SAFETY: libc::kill with a non-zero pid is safe; the worst case is
            // ESRCH (child already gone) which we ignore.
            unsafe {
                libc::kill(pid, libc::SIGTERM);
            }
        }
    }
}

/// Register the atexit callback once at app startup. Must be called from
/// `lib.rs` before any live capture can run.
pub fn install_exit_handler() {
    #[cfg(unix)]
    unsafe {
        libc::atexit(kill_ffmpeg_on_exit);
    }
}

// ============================================================================
// Types
// ============================================================================

/// A discovered local camera / capture device
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct CameraDevice {
    /// Device index or identifier (OS-specific)
    pub id: String,
    /// Human-readable device name
    pub name: String,
    /// Whether this is a video device (vs audio-only)
    pub is_video: bool,
}

/// The type of live capture source
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "type")]
pub enum CaptureSource {
    /// Local camera/capture card device
    LocalDevice { device_id: String },
    /// Network stream URL (RTSP/RTMP/HLS/HTTP)
    NetworkStream { url: String },
}

/// Result returned when a live capture session starts successfully
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct LiveCaptureSession {
    /// Local HTTP URL pointing to the HLS playlist (live.m3u8).
    /// Use this with hls.js for DVR-capable live playback.
    pub hls_url: String,
    /// Path where the MP4 recording is being saved
    pub recording_path: String,
}

/// Status of the live capture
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
    /// The HLS server continues to serve this directory even after recording stops,
    /// so the frontend can seek through the completed DVR buffer.
    current_hls_dir: Arc<Mutex<Option<PathBuf>>>,
    /// Signals the HLS HTTP server thread to shut down (app exit or new session start)
    server_shutdown: Arc<Mutex<bool>>,
    /// Random token required on every HLS request; prevents other local
    /// processes from scraping the camera feed.
    hls_token: Arc<Mutex<Option<String>>>,
    /// Ring buffer of recent FFmpeg stderr lines — continuously drained by a
    /// background thread so a crashed process leaves diagnostic context behind.
    stderr_tail: StderrRing,
    /// True when the current session's MP4 output is **not** moov-at-front
    /// after a graceful close, so callers must run `finalize_fragmented_mp4`
    /// to relocate moov. This is the case for the tee-based device path,
    /// which writes a plain MP4 (moov at end) to share the encoder between
    /// outputs. The multi-output network path uses `-movflags +faststart`
    /// and writes moov-at-front in-place, so this flag is `false` there.
    needs_post_finalize: Arc<Mutex<bool>>,
}

impl LiveStreamManager {
    pub fn new() -> Self {
        Self {
            process: Arc::new(Mutex::new(None)),
            status: Arc::new(Mutex::new(CaptureStatus::Idle)),
            current_recording_path: Arc::new(Mutex::new(None)),
            current_hls_dir: Arc::new(Mutex::new(None)),
            server_shutdown: Arc::new(Mutex::new(false)),
            hls_token: Arc::new(Mutex::new(None)),
            stderr_tail: Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_RING_CAPACITY))),
            needs_post_finalize: Arc::new(Mutex::new(false)),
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
    /// `finalize_fragmented_mp4` is invoked **only** when the graceful
    /// path timed out and we had to SIGKILL FFmpeg (`ShutdownResult::
    /// Forced`). On the graceful path FFmpeg has already produced a
    /// moov-at-front MP4 on its own; re-muxing it would waste time and
    /// disk I/O.
    pub fn force_stop(&self) {
        DBP_FFMPEG_PID.store(0, Ordering::SeqCst);
        if let Ok(mut shutdown) = self.server_shutdown.lock() {
            *shutdown = true;
        }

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
                .map(|mut child| shutdown_ffmpeg_with_grace(&mut child, Duration::from_secs(12)))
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

        // Run the moov-relocation remux when either:
        //   - the session was a device (tee) recording, whose MP4 is
        //     moov-at-end after a graceful close, OR
        //   - we SIGKILLed FFmpeg before it could finish its own
        //     `+faststart` pass on the network multi-output path.
        let should_remux = matches!(shutdown_result, Some(ShutdownResult::Graceful)) && needs_post
            || matches!(shutdown_result, Some(ShutdownResult::Forced));

        if should_remux {
            if let Some(path) = recording_path {
                if Path::new(&path).exists() {
                    if let Err(e) = finalize_fragmented_mp4(&path) {
                        log::warn!("force_stop: MP4 remux failed: {e}");
                    }
                }
            }
        }
    }
}

/// Outcome of a graceful FFmpeg shutdown. Callers use this to decide
/// whether to run the safety-net `finalize_fragmented_mp4` remux: on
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
    /// in any state; callers should attempt `finalize_fragmented_mp4`
    /// as a recovery step.
    Forced,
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
fn push_stderr_line(tail: &StderrRing, line: String) {
    if let Ok(mut guard) = tail.lock() {
        if guard.len() >= STDERR_RING_CAPACITY {
            guard.pop_front();
        }
        guard.push_back(line);
    }
}

/// Return the subset of recent stderr lines that look diagnostically useful,
/// or the whole tail if no specific error pattern matched.
fn summarize_stderr(tail: &StderrRing) -> String {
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
// Helper functions
// ============================================================================

// ============================================================================
// Disk-space guard
// ============================================================================

/// Minimum free space required to start a live recording (500 MB).
const MIN_FREE_BYTES: u64 = 500 * 1024 * 1024;

/// Returns the number of free bytes available on the volume containing `dir`.
/// Returns `u64::MAX` if the check cannot be performed (e.g. unknown platform).
#[cfg(unix)]
fn get_available_bytes(dir: &std::path::Path) -> u64 {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let Ok(c_path) = CString::new(dir.as_os_str().as_bytes()) else {
        return u64::MAX;
    };

    // SAFETY: statvfs is a well-defined POSIX syscall; the struct is zeroed before use.
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::statvfs(c_path.as_ptr(), &mut stat) };
    if rc != 0 {
        return u64::MAX;
    }
    stat.f_bavail as u64 * stat.f_frsize as u64
}

#[cfg(windows)]
fn get_available_bytes(_dir: &std::path::Path) -> u64 {
    // Windows check requires the `windows` crate; skip for now and allow the operation.
    u64::MAX
}

/// Fail fast if the target directory has less than `MIN_FREE_BYTES` available.
fn check_disk_space(output_path: &str) -> AppResult<()> {
    let path = std::path::Path::new(output_path);
    let dir = path.parent().unwrap_or_else(|| std::path::Path::new("."));

    // Create the directory now so statvfs can stat an existing path
    let _ = std::fs::create_dir_all(dir);

    let available = get_available_bytes(dir);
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

/// Create a uniquely-named temporary directory for HLS segments.
fn create_hls_temp_dir() -> AppResult<PathBuf> {
    let base = std::env::temp_dir();
    // Use first 8 chars of a UUID for a short but unique name
    let uid = uuid::Uuid::new_v4().to_string().replace('-', "");
    let dir = base.join(format!("dbp_live_{}", &uid[..8]));
    std::fs::create_dir_all(&dir)
        .map_err(|e| AppError::Internal(format!("Failed to create HLS temp dir: {e}")))?;
    Ok(dir)
}

/// Find an available TCP port on localhost by binding to port 0
fn find_available_port() -> AppResult<u16> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| AppError::Internal(format!("Failed to find available port: {e}")))?;
    let port = listener
        .local_addr()
        .map_err(|e| AppError::Internal(format!("Failed to get local address: {e}")))?
        .port();
    // Drop listener to release the port for our relay server
    drop(listener);
    Ok(port)
}

/// Build platform-specific FFmpeg input arguments for a local device.
///
/// Returns `(args, audio_map_spec)`. `audio_map_spec` is the `-map` value
/// the caller should pass for the audio stream — `Some("0:a:0?")` when
/// audio is in the same input as video (macOS / Windows combined input),
/// `Some("1:a:0?")` when audio comes from a separate input (Linux pulse),
/// and `None` when no audio device is available (e.g. headless Windows
/// machine with no recording devices).
///
/// Audio is captured from the platform's default input device — the user
/// hasn't picked one explicitly in the dialog, so we follow the OS default
/// (matches what other capture apps do).
///
/// Pixel format / video size are intentionally NOT forced — letting
/// avfoundation / dshow / v4l2 auto-negotiate with the device avoids
/// "Selected pixel format is not supported" startup failures on cameras
/// that don't advertise the usual uyvy422 / nv12 format.
fn build_device_input_args(device_id: &str) -> (Vec<String>, Option<String>) {
    #[cfg(target_os = "macos")]
    {
        // AVFoundation combined-input syntax: `-i "VIDEO_IDX:AUDIO_IDX"`.
        // The literal `default` selects the system default microphone,
        // so we get audio without making the user enumerate audio devices
        // separately. Both streams arrive as input 0, hence "0:a:0?".
        (
            vec![
                "-f".to_string(),
                "avfoundation".to_string(),
                "-framerate".to_string(),
                "30".to_string(),
                "-i".to_string(),
                format!("{device_id}:default"),
            ],
            Some("0:a:0?".to_string()),
        )
    }

    #[cfg(target_os = "windows")]
    {
        // dshow supports a combined `video=VNAME:audio=ANAME` form in a
        // single `-i`. There's no "default" keyword on dshow, so we have
        // to discover an audio device by enumerating. If discovery fails
        // or no audio device exists, fall back to video-only.
        if let Some(audio_name) = find_default_dshow_audio_device() {
            (
                vec![
                    "-f".to_string(),
                    "dshow".to_string(),
                    "-framerate".to_string(),
                    "30".to_string(),
                    "-i".to_string(),
                    format!("video={device_id}:audio={audio_name}"),
                ],
                Some("0:a:0?".to_string()),
            )
        } else {
            log::warn!("No dshow audio device found — recording video only");
            (
                vec![
                    "-f".to_string(),
                    "dshow".to_string(),
                    "-framerate".to_string(),
                    "30".to_string(),
                    "-i".to_string(),
                    format!("video={device_id}"),
                ],
                None,
            )
        }
    }

    #[cfg(target_os = "linux")]
    {
        // v4l2 is video-only; audio needs a second input. PulseAudio is
        // the default sound server on every mainstream desktop distro
        // (Ubuntu, Fedora, Debian, openSUSE) and runs in user session, so
        // `-i default` resolves to whatever the user's selected input
        // source is in their system settings. If pulse isn't running,
        // FFmpeg will error out at start — surfacing a clear failure
        // beats silently producing audioless recordings.
        (
            vec![
                "-f".to_string(),
                "v4l2".to_string(),
                "-framerate".to_string(),
                "30".to_string(),
                "-i".to_string(),
                device_id.to_string(),
                "-f".to_string(),
                "pulse".to_string(),
                "-thread_queue_size".to_string(),
                "1024".to_string(),
                "-i".to_string(),
                "default".to_string(),
            ],
            Some("1:a:0?".to_string()),
        )
    }
}

/// Find the first available DirectShow audio device on Windows, used to
/// auto-attach the system microphone to a video-only capture. Returns
/// `None` when discovery fails or no audio devices are present — the
/// caller falls back to video-only recording in that case.
#[cfg(target_os = "windows")]
fn find_default_dshow_audio_device() -> Option<String> {
    let ffmpeg = get_ffmpeg_path().ok()?;
    let output = Command::new(&ffmpeg)
        .args(["-f", "dshow", "-list_devices", "true", "-i", "dummy"])
        .output()
        .ok()?;
    let stderr = String::from_utf8_lossy(&output.stderr);

    let mut in_audio_section = false;
    for line in stderr.lines() {
        if line.contains("DirectShow video devices") {
            in_audio_section = false;
            continue;
        }
        if line.contains("DirectShow audio devices") {
            in_audio_section = true;
            continue;
        }
        if in_audio_section {
            // dshow list format: [dshow @ ...] "Device Name" (audio)
            if let Some(quote_start) = line.find('"') {
                if let Some(quote_end) = line[quote_start + 1..].find('"') {
                    let name = line[quote_start + 1..quote_start + 1 + quote_end].to_string();
                    if !name.is_empty() {
                        log::info!("Auto-selected dshow audio device: {name}");
                        return Some(name);
                    }
                }
            }
        }
    }
    None
}

/// Build FFmpeg input arguments for a network stream.
///
/// Network sources jitter: RTSP servers reorder packets, RTMP origins
/// drop frames, public HLS playlists go through CDNs that occasionally
/// 5xx. Without resilience flags, any of those will crash FFmpeg's
/// demuxer and surface as a `live-capture-interrupted` event — which
/// triggers a full reconnect, resets the HLS playlist, and orphans the
/// in-flight recording. The flags below absorb those transient errors
/// in-process so the recording keeps growing rather than restarting.
fn build_network_input_args(url: &str) -> Vec<String> {
    const TIMEOUT_US: &str = "10000000"; // 10 seconds in microseconds

    // Resilience flags applied to every network source:
    //   -fflags +genpts+discardcorrupt
    //     genpts:        synthesise missing presentation timestamps so the
    //                    muxer doesn't bail when the source omits them.
    //     discardcorrupt: drop frames with invalid CRC instead of aborting
    //                    — the next IDR will resync the encoder.
    //   -err_detect ignore_err
    //     Loosen the bitstream parser so a malformed NAL doesn't kill the
    //     process. We're not transcoding video anyway, just remuxing.
    //   -thread_queue_size 1024
    //     Larger producer/consumer queue between demux and mux so a brief
    //     network stall doesn't drop frames or backpressure the muxer.
    let mut args: Vec<String> = vec![
        "-fflags".to_string(),
        "+genpts+discardcorrupt".to_string(),
        "-err_detect".to_string(),
        "ignore_err".to_string(),
        "-thread_queue_size".to_string(),
        "1024".to_string(),
    ];

    if url.starts_with("rtsp://") {
        // RTSP has no input-side reconnect in FFmpeg (the demuxer doesn't
        // expose one), so we lean on TCP retransmission + stimeout and let
        // discardcorrupt mop up jitter from kernel reordering.
        args.extend([
            "-rtsp_transport".to_string(),
            "tcp".to_string(),
            // Socket-level timeout — most RTSP implementations honour this.
            "-stimeout".to_string(),
            TIMEOUT_US.to_string(),
            "-i".to_string(),
            url.to_string(),
        ]);
    } else {
        // HTTP / HLS / RTMP / SRT — these all share the avio reconnect
        // machinery, which retries failed reads at the byte level
        // without tearing down the muxer.
        //
        // `-reconnect 1`           enable reconnect on network errors
        // `-reconnect_streamed 1`  allow reconnect for non-seekable
        //                          inputs (live HLS, RTMP)
        // `-reconnect_delay_max 5` cap exponential backoff at 5 s
        //
        // NOTE: we deliberately do NOT pass `-reconnect_at_eof 1`. That
        // flag tells FFmpeg "treat every EOF as a network hiccup and
        // retry", which deadlocks HLS playlist fetches: every
        // master/variant `.m3u8` response is short and ends in EOF by
        // design, so the flag spins us forever re-fetching the same
        // 1 KB master.m3u8 instead of moving on to the variant + first
        // segment. `wait_for_m3u8` then times out after 15 s with the
        // misleading message about no segment landing. Without
        // `-reconnect_at_eof`, transient connection errors still get
        // retried, but normal stream-end EOFs propagate cleanly.
        args.extend([
            "-reconnect".to_string(),
            "1".to_string(),
            "-reconnect_streamed".to_string(),
            "1".to_string(),
            "-reconnect_delay_max".to_string(),
            "5".to_string(),
            "-timeout".to_string(),
            TIMEOUT_US.to_string(),
            "-i".to_string(),
            url.to_string(),
        ]);
    }

    args
}

/// Get the platform-appropriate hardware-accelerated encoder, falling back to libx264.
///
/// All variants output 8-bit 4:2:0 chroma (`yuv420p`) with a **1-second**
/// key-frame interval aligned to `hls_time=1`. Both are REQUIRED for:
///   - Browser / WebView decoding (WebKit only reliably plays yuv420p H.264).
///   - HLS segment boundaries starting on an IDR frame (otherwise hls.js cannot
///     independently decode a segment and reports duration≈0, width=0, height=0).
///
/// Why 1-second segments (down from 2 s): end-to-end live latency is dominated
/// by `hls_time + hls.js liveSync`, both of which drop with segment size. Cuts
/// perceived latency roughly in half at the cost of ~doubling segment file
/// count and a slight bitrate uptick from more frequent I-frames.
fn get_hw_encoder_args() -> Vec<String> {
    // Common output constraints enforced on every platform.
    //
    // -vf scale=...:trunc(...)*2,setsar=1
    //                    → force even dimensions (H.264 needs them) AND
    //                      square pixels. Capture cards and dshow devices on
    //                      Windows often advertise non-square SAR (e.g. 16:9
    //                      anamorphic with SAR 4:3), which makes hls.js /
    //                      WebView render the stream noticeably stretched.
    //                      `setsar=1` writes square-pixel SAR into the H.264
    //                      VUI so the player sizes the frame correctly.
    // -pix_fmt yuv420p   → WebView H.264 decode compatibility.
    // -r 30              → constant frame rate output (avfoundation can drift,
    //                      which makes HLS segment timing unreliable).
    // -g 30              → 1-second GOP at 30 fps so every HLS segment is one
    //                      GOP. Lower latency at small bitrate cost.
    // -force_key_frames  → encoder-agnostic IDR interval. -keyint_min and
    //                      -sc_threshold only work on libx264, so on
    //                      videotoolbox / nvenc the encoder was free to skip
    //                      keyframes between our 1-second segment boundaries.
    //                      The expr form inserts an IDR at t = 0, 1, 2, …
    //                      which aligns exactly with hls_time=1.
    let common = || -> Vec<String> {
        vec![
            "-vf".to_string(),
            "scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1".to_string(),
            "-pix_fmt".to_string(),
            "yuv420p".to_string(),
            "-r".to_string(),
            "30".to_string(),
            "-profile:v".to_string(),
            "main".to_string(),
            "-g".to_string(),
            "30".to_string(),
            "-force_key_frames".to_string(),
            "expr:gte(t,n_forced)".to_string(),
        ]
    };

    // Bitrate ceiling shared across HW encoders. 5 Mbps targets a 1080p30
    // broadcast that still fits comfortably under the WebView's HTTP buffer
    // and stays smooth on consumer Wi-Fi. `-maxrate` + `-bufsize` cap peak
    // spikes (action scenes, scene cuts) so HLS segment sizes remain
    // predictable — without them, VBR encoders can briefly output 20 Mbps+
    // and stall hls.js on slower clients.
    let rate_control = || -> Vec<String> {
        vec![
            "-b:v".to_string(),
            "5000k".to_string(),
            "-maxrate".to_string(),
            "6000k".to_string(),
            "-bufsize".to_string(),
            "10000k".to_string(),
        ]
    };

    #[cfg(target_os = "macos")]
    {
        let mut args = vec![
            "-c:v".to_string(),
            "h264_videotoolbox".to_string(),
            "-realtime".to_string(),
            "1".to_string(),
            "-allow_sw".to_string(),
            "1".to_string(), // fall back to software encoding if the GPU encoder rejects the format
        ];
        args.extend(rate_control());
        args.extend(common());
        args
    }

    #[cfg(target_os = "windows")]
    {
        // p1 is the fastest preset (lowest quality), p4 the balanced default.
        // For live capture analysis quality matters — p4 buys substantially
        // cleaner frames at modest CPU/GPU cost while still hitting realtime
        // at 1080p30 on entry-level NVIDIA hardware. `tune=ull` keeps the
        // encoder in ultra-low-latency mode regardless of preset.
        let mut args = vec![
            "-c:v".to_string(),
            "h264_nvenc".to_string(),
            "-preset".to_string(),
            "p4".to_string(),
            "-tune".to_string(),
            "ull".to_string(),
            "-rc".to_string(),
            "cbr".to_string(),
            "-zerolatency".to_string(),
            "1".to_string(),
        ];
        args.extend(rate_control());
        args.extend(common());
        args
    }

    #[cfg(target_os = "linux")]
    {
        let mut args = vec![
            "-c:v".to_string(),
            "libx264".to_string(),
            "-preset".to_string(),
            "ultrafast".to_string(),
            "-tune".to_string(),
            "zerolatency".to_string(),
        ];
        args.extend(rate_control());
        args.extend(common());
        args
    }
}

/// CORS headers applied to every HLS response, including error status codes.
///
/// Without these, a 404 while FFmpeg is still producing the first segment
/// would be blocked by the WebView under the CORS policy, and hls.js would
/// fail with a fatal `manifestLoadError` instead of retrying.
const HLS_CORS_HEADERS: &str = concat!(
    "Access-Control-Allow-Origin: *\r\n",
    "Access-Control-Allow-Methods: GET, OPTIONS\r\n",
    "Access-Control-Allow-Headers: Range\r\n",
    "Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n",
);

/// Write a minimal HTTP error response with CORS headers attached.
fn write_error(stream: &mut TcpStream, status_line: &str, body: &str) {
    let header = format!(
        "{status_line}\r\nContent-Type: text/plain\r\nContent-Length: {}\r\n{HLS_CORS_HEADERS}\r\n",
        body.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(body.as_bytes());
}

/// Parse the `token` query parameter out of a raw path like `/live.m3u8?token=abc`.
fn extract_token(raw_path: &str) -> Option<&str> {
    let query = raw_path.split('?').nth(1)?;
    for kv in query.split('&') {
        if let Some(v) = kv.strip_prefix("token=") {
            return Some(v);
        }
    }
    None
}

/// Copy `len` bytes from `file` (already positioned) to `stream` in small chunks.
/// Returns early on the first write error, which is the normal case when the
/// client (hls.js) cancels a request mid-segment.
fn stream_range(file: &mut File, stream: &mut TcpStream, mut remaining: u64) {
    let mut buf = [0u8; STREAM_CHUNK_BYTES];
    while remaining > 0 {
        let want = remaining.min(buf.len() as u64) as usize;
        let read = match file.read(&mut buf[..want]) {
            Ok(0) => break,
            Ok(n) => n,
            Err(_) => break,
        };
        if stream.write_all(&buf[..read]).is_err() {
            break;
        }
        remaining -= read as u64;
    }
}

/// Start a lightweight HTTP file server that serves HLS segments and playlists.
///
/// Handles concurrent client connections (one thread per request).
/// Supports:
/// - GET for `.m3u8`, `.ts`, `.m4s` files
/// - Range requests (needed for some seek operations)
/// - CORS headers on EVERY response, including errors (required for WebView)
/// - OPTIONS preflight
/// - Bearer-like `?token=...` authentication
fn start_hls_server(
    port: u16,
    hls_dir: PathBuf,
    shutdown: Arc<Mutex<bool>>,
    token: Arc<Mutex<Option<String>>>,
) {
    thread::spawn(move || {
        let listener = match TcpListener::bind(format!("127.0.0.1:{port}")) {
            Ok(l) => l,
            Err(e) => {
                log::error!("HLS server failed to bind on port {port}: {e}");
                return;
            }
        };
        listener.set_nonblocking(true).ok();
        log::info!(
            "HLS file server on 127.0.0.1:{port}, serving {}",
            hls_dir.display()
        );

        loop {
            if *shutdown.lock().unwrap_or_else(|e| e.into_inner()) {
                log::info!("HLS server shutting down");
                break;
            }
            match listener.accept() {
                Ok((stream, _)) => {
                    let dir = hls_dir.clone();
                    let token = Arc::clone(&token);
                    thread::spawn(move || handle_hls_request(stream, dir, token));
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(50));
                }
                Err(e) => {
                    log::warn!("HLS server accept error: {e}");
                    break;
                }
            }
        }
    });
}

fn handle_hls_request(mut stream: TcpStream, dir: PathBuf, token: Arc<Mutex<Option<String>>>) {
    let mut buf = [0u8; 8192];
    let n = match stream.read(&mut buf) {
        Ok(0) | Err(_) => return,
        Ok(n) => n,
    };

    let request = String::from_utf8_lossy(&buf[..n]);
    let first_line = request.lines().next().unwrap_or("");

    // OPTIONS preflight
    if first_line.starts_with("OPTIONS") {
        let _ = stream.write_all(
            concat!(
                "HTTP/1.1 204 No Content\r\n",
                "Access-Control-Allow-Origin: *\r\n",
                "Access-Control-Allow-Methods: GET, OPTIONS\r\n",
                "Access-Control-Allow-Headers: Range\r\n",
                "Access-Control-Max-Age: 86400\r\n",
                "\r\n"
            )
            .as_bytes(),
        );
        return;
    }

    // Parse path from "GET /filename HTTP/1.1"
    let raw_path = match first_line.split_whitespace().nth(1) {
        Some(p) => p,
        None => {
            write_error(&mut stream, "HTTP/1.1 400 Bad Request", "Bad Request");
            return;
        }
    };

    // Token auth: reject requests without a matching token (if one is set).
    {
        let expected = token.lock().ok().and_then(|g| g.clone());
        if let Some(expected) = expected {
            let supplied = extract_token(raw_path).unwrap_or("");
            if supplied != expected {
                write_error(&mut stream, "HTTP/1.1 401 Unauthorized", "Unauthorized");
                return;
            }
        }
    }

    // Strip query string
    let path_clean = raw_path
        .split('?')
        .next()
        .unwrap_or("")
        .trim_start_matches('/');
    let file_path = dir.join(path_clean);

    // Security: reject path traversal attempts
    if !file_path.starts_with(&dir) {
        write_error(&mut stream, "HTTP/1.1 403 Forbidden", "Forbidden");
        return;
    }

    let content_type = match file_path.extension().and_then(|e| e.to_str()) {
        Some("m3u8") => "application/vnd.apple.mpegurl",
        Some("ts") => "video/mp2t",
        Some("m4s") | Some("mp4") => "video/mp4",
        _ => "application/octet-stream",
    };
    let is_playlist = path_clean.ends_with(".m3u8");

    // Playlists need a rewrite so every segment URI carries the ?token=...
    // that the WebView won't forward automatically from the manifest request
    // (HTTP relative URLs don't inherit a parent URL's query string).
    if is_playlist {
        serve_playlist(&mut stream, &file_path, &token);
        return;
    }

    let mut file = match File::open(&file_path) {
        Ok(f) => f,
        Err(_) => {
            write_error(&mut stream, "HTTP/1.1 404 Not Found", "Not Found");
            return;
        }
    };
    let total = match file.metadata().map(|m| m.len()) {
        Ok(s) => s as usize,
        Err(_) => {
            write_error(
                &mut stream,
                "HTTP/1.1 500 Internal Server Error",
                "stat failed",
            );
            return;
        }
    };

    // Parse Range header
    let range_header = request
        .lines()
        .find(|l| l.to_ascii_lowercase().starts_with("range:"))
        .and_then(|l| l.split_once(':').map(|(_, v)| v))
        .map(|v| v.trim().to_string());

    let cache = "Cache-Control: public, max-age=31536000\r\n";

    if let Some(range) = range_header {
        if let Some((start, end)) = parse_range_header(&range, total) {
            let len = (end - start + 1) as u64;
            if file.seek(SeekFrom::Start(start as u64)).is_err() {
                write_error(
                    &mut stream,
                    "HTTP/1.1 500 Internal Server Error",
                    "seek failed",
                );
                return;
            }
            let header = format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Type: {content_type}\r\nContent-Length: {len}\r\nContent-Range: bytes {start}-{end}/{total}\r\nAccept-Ranges: bytes\r\n{HLS_CORS_HEADERS}{cache}\r\n"
            );
            if stream.write_all(header.as_bytes()).is_ok() {
                stream_range(&mut file, &mut stream, len);
            }
            return;
        }
    }

    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {total}\r\nAccept-Ranges: bytes\r\n{HLS_CORS_HEADERS}{cache}\r\n"
    );
    if stream.write_all(header.as_bytes()).is_ok() {
        stream_range(&mut file, &mut stream, total as u64);
    }
}

/// Serve an HLS playlist, rewriting each segment URI so it carries the same
/// `?token=...` the manifest was fetched with. Without this rewrite, hls.js
/// would request `/seg00000.ts` without the token and the server would 401.
fn serve_playlist(stream: &mut TcpStream, file_path: &Path, token: &Arc<Mutex<Option<String>>>) {
    let text = match std::fs::read_to_string(file_path) {
        Ok(t) => t,
        Err(_) => {
            write_error(stream, "HTTP/1.1 404 Not Found", "Not Found");
            return;
        }
    };

    let token_value = token.lock().ok().and_then(|g| g.clone());

    let body = match token_value {
        Some(tok) => rewrite_playlist_with_token(&text, &tok),
        None => text,
    };
    let bytes = body.as_bytes();

    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/vnd.apple.mpegurl\r\nContent-Length: {}\r\n{HLS_CORS_HEADERS}Cache-Control: no-cache, no-store\r\n\r\n",
        bytes.len()
    );
    if stream.write_all(header.as_bytes()).is_ok() {
        let _ = stream.write_all(bytes);
    }
}

/// Append `?token=<tok>` (or `&token=<tok>`) to every non-comment, non-blank
/// line in an HLS playlist. Comments (`#...`) and blank lines are passed
/// through untouched. Preserves the original line endings.
fn rewrite_playlist_with_token(playlist: &str, token: &str) -> String {
    let mut out = String::with_capacity(playlist.len() + playlist.len() / 8);
    for line in playlist.split_inclusive('\n') {
        // Separate the textual content from the trailing line terminator
        // so our injection never lands between CR/LF bytes.
        let (body, terminator) = match line.find(['\n', '\r']) {
            Some(idx) => (&line[..idx], &line[idx..]),
            None => (line, ""),
        };
        let trimmed = body.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            out.push_str(line);
        } else {
            out.push_str(body);
            out.push(if body.contains('?') { '&' } else { '?' });
            out.push_str("token=");
            out.push_str(token);
            out.push_str(terminator);
        }
    }
    out
}

fn parse_range_header(range: &str, total: usize) -> Option<(usize, usize)> {
    let stripped = range.strip_prefix("bytes=")?;
    let (start_str, end_str) = stripped.split_once('-')?;
    let start: usize = start_str.trim().parse().ok()?;
    let end: usize = if end_str.trim().is_empty() {
        total.saturating_sub(1)
    } else {
        end_str.trim().parse().ok()?
    };
    if start <= end && end < total {
        Some((start, end))
    } else {
        None
    }
}

// ============================================================================
// Tauri Commands
// ============================================================================

/// macOS-only: Apple's Desk View Camera is a virtual `.deskViewCamera`
/// `AVCaptureDevice` introduced in macOS 13. FFmpeg's avfoundation indev
/// enumerates devices through the legacy `devicesWithMediaType:` API,
/// which returns *every* `AVCaptureDevice` — including this virtual one
/// alongside the real built-in camera. Native apps built on
/// `AVCaptureDeviceDiscoverySession` exclude `.deskViewCamera` from
/// `deviceTypes:` and never see it, which is why competing UIs only list
/// "MacBookPro-Kamera".
///
/// FFmpeg only gives us the localized display name, so we deny-list it
/// by name across the locales we ship UI in plus a few widely-used
/// global locales. Unmatched locales will still leak the device through;
/// extend the list as users report missing translations.
///
/// Gated to macOS so non-Apple CI (Linux clippy) doesn't flag it as
/// dead code — the only caller is inside `#[cfg(target_os = "macos")]`.
#[cfg(target_os = "macos")]
fn is_desk_view_camera(name: &str) -> bool {
    const PATTERNS: &[&str] = &[
        "Desk View",            // English ("Desk View Camera")
        "Schreibtischansicht",  // German ("Schreibtischansicht-Kamera")
        "Vue Bureau",           // French
        "Vista del escritorio", // Spanish (es-ES)
        "Vista de escritorio",  // Spanish (variant)
        "Vista scrivania",      // Italian
        "桌面视图",             // Chinese Simplified
        "桌面視圖",             // Chinese Traditional
        "デスクビュー",         // Japanese
        "데스크 뷰",            // Korean
    ];
    PATTERNS.iter().any(|p| name.contains(p))
}

/// Enumerate macOS AVFoundation video devices, returning `(index, name)` pairs
/// in the order FFmpeg reports them.
///
/// Used by both `discover_local_cameras` (initial dialog population) and
/// `start_live_capture` (re-resolution at capture time). Splitting it out is
/// what fixes the "preview shows USB, recording shows built-in" bug: the
/// AVFoundation index for a given device is not stable across FFmpeg
/// invocations — `AVCaptureDeviceDiscoverySession` may reorder external vs
/// built-in cameras depending on which device was most recently active,
/// which is exactly what happens when WebRTC briefly opens the camera for
/// the dialog preview and then releases it before FFmpeg starts. Re-running
/// enumeration just before spawning FFmpeg gets a fresh, consistent index
/// matched to the name we stored at discovery time.
#[cfg(target_os = "macos")]
fn enumerate_macos_video_devices() -> AppResult<Vec<(String, String)>> {
    let ffmpeg = get_ffmpeg_path()?;
    // `ffmpeg -f avfoundation -list_devices true -i ""` prints the device
    // list to stderr and exits with a non-zero status (expected — there
    // is no input to actually open).
    let output = Command::new(&ffmpeg)
        .args(["-f", "avfoundation", "-list_devices", "true", "-i", ""])
        .output()
        .map_err(|e| AppError::Internal(format!("Failed to list devices: {e}")))?;

    let stderr = String::from_utf8_lossy(&output.stderr);
    log::debug!("Device discovery output:\n{stderr}");

    // Parse lines like:
    //   [AVFoundation indev @ 0x7f...] [0] FaceTime HD Camera
    //   [AVFoundation indev @ 0x7f...] [1] USB Capture HDMI
    // Capture group 1 = AVFoundation index, group 2 = device name.
    let device_re = Regex::new(r"\]\s*\[(\d+)\]\s*(.+)$").expect("valid regex");

    let mut devices = Vec::new();
    let mut in_video_section = false;
    for line in stderr.lines() {
        if line.contains("AVFoundation video devices:") {
            in_video_section = true;
            continue;
        }
        if line.contains("AVFoundation audio devices:") {
            in_video_section = false;
            continue;
        }
        if in_video_section {
            if let Some(caps) = device_re.captures(line) {
                let idx = caps[1].to_string();
                let name = caps[2].trim().to_string();
                if !name.is_empty()
                    && !name.contains("Capture screen")
                    && !is_desk_view_camera(&name)
                {
                    devices.push((idx, name));
                }
            }
        }
    }
    Ok(devices)
}

/// Resolve a device name to its current AVFoundation index by re-running
/// enumeration. Returns the index as a string suitable for FFmpeg's `-i`
/// argument. Errors if the named device is no longer present (e.g. the
/// user unplugged it between picking it in the dialog and clicking Create).
#[cfg(target_os = "macos")]
fn resolve_macos_device_index(name: &str) -> AppResult<String> {
    let pairs = enumerate_macos_video_devices()?;
    pairs
        .into_iter()
        .find(|(_, n)| n == name)
        .map(|(idx, _)| idx)
        .ok_or_else(|| {
            AppError::Validation(format!(
                "Camera '{name}' is no longer available. Reconnect the device and try again."
            ))
        })
}

/// Discover available local camera / capture card devices.
///
/// Uses `ffmpeg -list_devices` to enumerate devices on the current platform.
/// Returns a list of discovered video devices.
#[tauri::command]
#[specta]
pub async fn discover_local_cameras() -> AppResult<Vec<CameraDevice>> {
    let mut devices = Vec::new();

    #[cfg(target_os = "macos")]
    {
        // Use the device NAME as `id` so the frontend has a stable
        // identifier that survives AVFoundation index reordering. The
        // actual index is resolved fresh inside `start_live_capture` —
        // see `resolve_macos_device_index` for the why.
        for (_idx, name) in enumerate_macos_video_devices()? {
            devices.push(CameraDevice {
                id: name.clone(),
                name,
                is_video: true,
            });
        }
    }

    #[cfg(target_os = "windows")]
    {
        let ffmpeg = get_ffmpeg_path()?;
        let output = Command::new(&ffmpeg)
            .args(["-f", "dshow", "-list_devices", "true", "-i", "dummy"])
            .output()
            .map_err(|e| AppError::Internal(format!("Failed to list devices: {e}")))?;

        let stderr = String::from_utf8_lossy(&output.stderr);
        log::debug!("Device discovery output:\n{stderr}");

        let mut in_video_section = false;
        for line in stderr.lines() {
            if line.contains("DirectShow video devices") {
                in_video_section = true;
                continue;
            }
            if line.contains("DirectShow audio devices") {
                in_video_section = false;
                continue;
            }
            if in_video_section {
                // dshow format: [dshow @ ...] "Device Name" (video)
                if let Some(quote_start) = line.find('"') {
                    if let Some(quote_end) = line[quote_start + 1..].find('"') {
                        let name = line[quote_start + 1..quote_start + 1 + quote_end].to_string();
                        if !name.is_empty() {
                            devices.push(CameraDevice {
                                id: name.clone(),
                                name,
                                is_video: true,
                            });
                        }
                    }
                }
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        // List /dev/video* devices
        if let Ok(entries) = std::fs::read_dir("/dev") {
            for entry in entries.flatten() {
                let path = entry.path();
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    if name.starts_with("video") {
                        let device_path = path.to_string_lossy().to_string();
                        devices.push(CameraDevice {
                            id: device_path.clone(),
                            name: format!("Video Device ({device_path})"),
                            is_video: true,
                        });
                    }
                }
            }
        }
    }

    log::info!("Discovered {} camera device(s)", devices.len());
    Ok(devices)
}

/// Returns true if a stderr line is one of FFmpeg's progress-bar updates
/// (`frame= N fps= M ... bitrate=X speed=Y ...`). FFmpeg emits these every
/// ~33 ms at 30 fps via `\r` overwrites, and `BufReader::lines()` glues
/// them into one mega-line per `\n` boundary. Dropping them on the floor:
///   - cuts log-file I/O from ~30 lines/sec → near-zero during recording,
///   - keeps the `stderr_tail` ring populated with *errors and connection
///     events* instead of progress chatter that would evict them.
///
/// We're conservative: a real error line that *happens* to contain
/// `frame=` and `bitrate=` substrings is exceedingly unlikely.
fn is_ffmpeg_progress_line(line: &str) -> bool {
    line.contains("frame=") && line.contains("bitrate=")
}

/// Spawn a background thread that continuously drains FFmpeg's stderr into the
/// manager's ring buffer. Without this, stderr would eventually fill its pipe
/// buffer and block FFmpeg from writing further — which can stall encoding or
/// mask the root-cause error when the process crashes.
///
/// Progress-bar lines (`frame=… bitrate=…`) are dropped — see
/// `is_ffmpeg_progress_line` for why.
fn drain_stderr(stderr: std::process::ChildStderr, tail: StderrRing) {
    thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for line in reader.lines() {
            match line {
                Ok(l) => {
                    if is_ffmpeg_progress_line(&l) {
                        continue;
                    }
                    log::debug!("ffmpeg: {l}");
                    push_stderr_line(&tail, l);
                }
                Err(_) => break,
            }
        }
        log::debug!("stderr drain thread exiting");
    });
}

/// Poll until the HLS playlist references at least one fully-written segment,
/// or a timeout elapses. Merely checking `live.m3u8.exists()` is not enough:
/// FFmpeg creates the file early, then only writes `#EXTINF:` / segment-URI
/// pairs once each 2-second segment is flushed. If we hand hls.js an empty
/// playlist, it parses the init headers but can't resolve any track (duration
/// rounds to ~0, width/height stay 0, and the video renders as a single frame
/// with pause/play frozen).
///
/// Returns an error containing the recent stderr tail if the child exits first
/// or the timeout fires before any segment becomes ready.
fn wait_for_m3u8(
    m3u8: &Path,
    hls_dir: &Path,
    child: &Arc<Mutex<Option<Child>>>,
    tail: &StderrRing,
) -> AppResult<()> {
    let start = Instant::now();
    loop {
        if let Some(first) = find_first_ready_segment(m3u8, hls_dir, MIN_SEGMENT_BYTES) {
            log::info!("HLS playlist ready — first segment: {}", first.display());
            return Ok(());
        }

        // Has the process already exited? If so, bail early — don't wait the full timeout.
        {
            if let Ok(mut guard) = child.lock() {
                if let Some(c) = guard.as_mut() {
                    if let Ok(Some(status)) = c.try_wait() {
                        let msg = summarize_stderr(tail);
                        return Err(AppError::Internal(format!(
                            "FFmpeg exited before producing a playlist (status: {status}): {msg}"
                        )));
                    }
                }
            }
        }

        if start.elapsed() > M3U8_READY_TIMEOUT {
            let msg = summarize_stderr(tail);
            return Err(AppError::Internal(format!(
                "FFmpeg did not produce the first HLS segment within {}s. Recent output: {msg}",
                M3U8_READY_TIMEOUT.as_secs()
            )));
        }
        thread::sleep(Duration::from_millis(100));
    }
}

/// Parse the playlist and return the first segment path whose file exists
/// and has reached at least `min_size` bytes. Returns `None` while the
/// playlist is missing, empty, contains only headers, or references a
/// segment that hasn't been flushed yet.
fn find_first_ready_segment(m3u8: &Path, hls_dir: &Path, min_size: u64) -> Option<PathBuf> {
    let text = std::fs::read_to_string(m3u8).ok()?;
    let mut saw_extinf = false;
    for raw in text.lines() {
        let line = raw.trim();
        if line.starts_with("#EXTINF:") {
            saw_extinf = true;
            continue;
        }
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        // First non-blank, non-comment line after an #EXTINF: is a segment URI.
        if saw_extinf {
            let seg_path = hls_dir.join(line);
            if std::fs::metadata(&seg_path)
                .map(|m| m.len() >= min_size)
                .unwrap_or(false)
            {
                return Some(seg_path);
            }
            saw_extinf = false;
        }
    }
    None
}

/// Start a live capture session.
///
/// Launches FFmpeg as a child process with two outputs (native multi-output,
/// not `-f tee` — see the in-line comment in the body for why):
/// 1. Standard MP4 recording to `output_path` (`-movflags +faststart`, so the
///    moov atom is relocated to the front on graceful shutdown — no extra
///    remux pass needed in the happy path).
/// 2. HLS segments + playlist in a temp dir, served via an internal HTTP
///    server on a dynamic port (token-authenticated, see `start_hls_server`).
///
/// Returns only after FFmpeg has produced the first playlist, so hls.js never
/// sees a 404 on its initial manifest load.
#[tauri::command]
#[specta]
pub async fn start_live_capture(
    source: CaptureSource,
    output_path: String,
    manager: tauri::State<'_, LiveStreamManager>,
    app: tauri::AppHandle,
) -> AppResult<LiveCaptureSession> {
    // Ensure no existing capture is running
    if lock(&manager.process, "process")?.is_some() {
        return Err(AppError::Validation(
            "A live capture session is already running. Stop it first.".to_string(),
        ));
    }

    // Validate the destination before doing anything else: the parent
    // directory must exist and be canonicalisable, and the leaf must be a
    // `.mp4` file. This prevents a malicious IPC caller from coercing
    // FFmpeg into writing over arbitrary system files (e.g.
    // `~/.ssh/authorized_keys`) via the `tee` muxer.
    let validated = validate_parent_path(&output_path)?;
    let output_ext = validated
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    if output_ext.as_deref() != Some("mp4") {
        return Err(AppError::Validation(
            "Live capture output must be a .mp4 file".into(),
        ));
    }
    // Shadow `output_path` with the canonical form so the rest of the
    // function (FFmpeg `tee` muxer string, recording_path persistence, etc.)
    // operates on a verified path.
    let output_path = validated.to_string_lossy().to_string();

    *lock(&manager.status, "status")? = CaptureStatus::Starting;

    // Fail fast if there isn't enough disk space before spawning FFmpeg
    if let Err(e) = check_disk_space(&output_path) {
        *lock(&manager.status, "status")? = CaptureStatus::Idle;
        return Err(e);
    }

    // Shut down any previous HLS server and clean up its temp dir before starting a new session.
    *lock(&manager.server_shutdown, "shutdown")? = true;
    thread::sleep(Duration::from_millis(150)); // let old server thread notice
    *lock(&manager.server_shutdown, "shutdown")? = false;

    if let Some(dir) = lock(&manager.current_hls_dir, "hls_dir")?.take() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    lock(&manager.stderr_tail, "stderr_tail")?.clear();

    let ffmpeg = get_ffmpeg_path()?;
    let port = find_available_port()?;

    // Create temp directory for HLS segments
    let hls_dir = create_hls_temp_dir()?;
    let hls_m3u8 = hls_dir.join("live.m3u8");
    let hls_seg_pattern = hls_dir.join("seg%05d.ts");

    // Generate a per-session random token so other local processes can't scrape the stream.
    let token = uuid::Uuid::new_v4().to_string().replace('-', "");
    let hls_url = format!("http://127.0.0.1:{port}/live.m3u8?token={token}");
    *lock(&manager.hls_token, "hls_token")? = Some(token);

    // Ensure the output directory exists (frontend may target ~/Desktop/LiveCaptures/)
    if let Some(parent) = Path::new(&output_path).parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| AppError::Internal(format!("Failed to create output directory: {e}")))?;
    }

    // Touch the output file so that backend validation checks (like create_project) don't fail parsing.
    // FFmpeg is invoked with -y so it will seamlessly overwrite this file.
    if let Err(e) = File::create(&output_path) {
        return Err(AppError::Internal(format!(
            "Failed to touch output recording file: {e}"
        )));
    }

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
                let resolved = resolve_macos_device_index(device_id).inspect_err(|_| {
                    if let Ok(mut s) = manager.status.lock() {
                        *s = CaptureStatus::Idle;
                    }
                })?;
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
        CaptureSource::NetworkStream { url } => {
            (build_network_input_args(url), Some("0:a:0?".to_string()))
        }
    };

    let mut cmd = Command::new(&ffmpeg);
    cmd.arg("-y"); // overwrite

    for arg in &input_args {
        cmd.arg(arg);
    }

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

    // Helper: emit `-map 0:v:0?` plus the audio map (if any) onto `cmd`.
    // Centralising this keeps both branches honest about which streams
    // are being routed to each output muxer.
    let apply_stream_maps = |cmd: &mut Command| {
        cmd.args(["-map", "0:v:0?"]);
        if let Some(am) = &audio_map {
            cmd.args(["-map", am]);
        }
    };

    match &source {
        CaptureSource::LocalDevice { .. } => {
            // **Device path: `-f tee` so the hardware encoder runs once
            // and fans out to MP4 + HLS sub-muxers.** Multi-output
            // would force two independent encoder invocations — on
            // older Intel Macs with a single H.264 hardware slot one
            // would fall back to libx264 software and double per-frame
            // CPU.
            //
            // Trade-offs of tee vs multi-output here:
            //   - MP4 sub-muxer is plain (no `+faststart`). FFmpeg's
            //     tee AVIOContext doesn't support the seek-back pass
            //     the faststart flag would require; trying it
            //     produces a 0-byte MP4 (observed bug). Instead we
            //     write moov-at-end and run our own remux pass on
            //     graceful close, which is cheap (`-c copy`).
            //   - Shutdown is faster because FFmpeg doesn't do its own
            //     faststart pass — moov-at-end means "flush mdat,
            //     write moov, close".
            apply_stream_maps(&mut cmd);
            for arg in &get_hw_encoder_args() {
                cmd.arg(arg);
            }
            // Only emit `-c:a` when there's actually an audio stream to
            // encode — passing it without a mapped audio input makes
            // FFmpeg complain about an option with no matching stream.
            if audio_map.is_some() {
                cmd.args(["-c:a", "aac", "-b:a", "128k"]);
            }
            cmd.arg("-f").arg("tee");
            let mp4_path = output_path.replace('\\', "/");
            cmd.arg(format!("[f=mp4]{mp4_path}|{hls_sub_args}"));
        }
        CaptureSource::NetworkStream { .. } => {
            // **Network path: native multi-output.** `-c copy` for the
            // video stream means there's no encoder to share, so the
            // two outputs cost essentially the same as one (both are
            // remux). Multi-output lets us use `-movflags +faststart`
            // on the MP4 muxer — FFmpeg does the moov-relocation pass
            // internally on graceful close and we skip the post-step.
            //
            // Each block restates `-map` and codec args because FFmpeg
            // option scoping is "applies to the next output URL".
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

    // Redact `user:pass@host` userinfo before logging — RTSP / HTTP / RTMP
    // network sources may carry credentials and the log file is persisted
    // on disk.
    log::info!(
        "Starting FFmpeg live capture: {}",
        redact_url_userinfo(&format!("{cmd:?}"))
    );

    let mut child = cmd.spawn().map_err(|e| {
        log::error!("Failed to spawn FFmpeg: {e}");
        if let Ok(mut s) = manager.status.lock() {
            *s = CaptureStatus::Error {
                message: e.to_string(),
            };
        }
        AppError::Internal(format!("Failed to start FFmpeg: {e}"))
    })?;

    // Publish the PID so the atexit hook can SIGKILL it if the app quits
    // through a path that skips LiveStreamManager::force_stop (see the
    // DBP_FFMPEG_PID docstring for why this matters on macOS).
    DBP_FFMPEG_PID.store(child.id() as i32, Ordering::SeqCst);

    // Start draining stderr IMMEDIATELY so its pipe never fills and so we
    // capture diagnostics even for a process that dies during startup.
    if let Some(stderr) = child.stderr.take() {
        drain_stderr(stderr, Arc::clone(&manager.stderr_tail));
    }

    // Start the HLS file server (keeps running even after recording stops for DVR seeking)
    start_hls_server(
        port,
        hls_dir.clone(),
        Arc::clone(&manager.server_shutdown),
        Arc::clone(&manager.hls_token),
    );

    // Persist state BEFORE waiting so wait_for_m3u8 can see the child via the manager.
    let hls_dir_for_wait = hls_dir.clone();
    *lock(&manager.process, "process")? = Some(child);
    *lock(&manager.current_recording_path, "recording_path")? = Some(output_path.clone());
    *lock(&manager.current_hls_dir, "hls_dir")? = Some(hls_dir);
    *lock(&manager.needs_post_finalize, "needs_post_finalize")? = needs_post_finalize;

    // Wait for FFmpeg to produce the first playable segment. If it fails, roll back state.
    if let Err(e) = wait_for_m3u8(
        &hls_m3u8,
        &hls_dir_for_wait,
        &manager.process,
        &manager.stderr_tail,
    ) {
        log::error!("Live capture startup failed: {e}");
        rollback_startup(&manager);
        return Err(e);
    }

    *lock(&manager.status, "status")? = CaptureStatus::Running;

    spawn_watchdog(
        Arc::clone(&manager.process),
        Arc::clone(&manager.status),
        Arc::clone(&manager.current_recording_path),
        Arc::clone(&manager.stderr_tail),
        app,
    );

    log::info!("Live capture started — recording to: {output_path}, HLS on {hls_url}");

    Ok(LiveCaptureSession {
        hls_url,
        recording_path: output_path,
    })
}

/// Tear down any partially-initialized session state after a startup failure.
/// Never panics — best-effort cleanup under lock poisoning.
///
/// Also deletes the 0-byte MP4 stub that `start_live_capture` touched
/// before spawning FFmpeg. Without this, every failed startup leaves an
/// empty file in the project directory — and if the frontend has
/// already mkdir'd the project folder, the user ends up staring at a
/// 0-byte `live_*.mp4` they can't play and don't know where it came
/// from. Only delete on the failure path: a successful startup leaves
/// the file alone so FFmpeg can fragment-write into it.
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
    if let Ok(mut sh) = manager.server_shutdown.lock() {
        *sh = true;
    }
    if let Ok(mut s) = manager.status.lock() {
        *s = CaptureStatus::Idle;
    }
    if let Ok(mut npf) = manager.needs_post_finalize.lock() {
        *npf = false;
    }

    // Remove the 0-byte (or tiny) stub that `File::create` touched. We
    // guard on size to avoid clobbering anything FFmpeg may have managed
    // to write before dying — `MIN_USEFUL_MP4_BYTES` from the watchdog
    // path applies here too: anything under one fmp4 fragment header is
    // unusable and not worth keeping.
    if let Some(path) = touched_path {
        const MIN_USEFUL_MP4_BYTES: u64 = 4 * 1024;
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
/// SIGKILL after the 10 s timeout.
///
/// **Idempotent**: returns `Ok("")` if no capture is running, so callers
/// can invoke this unconditionally on project close / open without
/// having to first ask "is anything running?". The frontend used to gate
/// this call on its own `status` field, which got out of sync (HMR,
/// store reset, window reload) and left orphaned FFmpeg children
/// writing segments forever — the symptom that surfaced as
/// "VideoPanel: video error 4" on the next project open.
///
/// Returns the path to the completed recording file, or `""` when there
/// was nothing to stop.
#[tauri::command]
#[specta]
pub async fn stop_live_capture(manager: tauri::State<'_, LiveStreamManager>) -> AppResult<String> {
    let recording_path = match lock(&manager.current_recording_path, "recording_path")?.clone() {
        Some(p) => p,
        None => {
            log::debug!("stop_live_capture called with no active session — treating as no-op");
            return Ok(String::new());
        }
    };

    *lock(&manager.status, "status")? = CaptureStatus::Stopping;

    // Snapshot whether the session needs a post-finalize remux to put
    // moov at the front of the MP4. See `LiveStreamManager::needs_post_finalize`.
    let needs_post = *lock(&manager.needs_post_finalize, "needs_post_finalize")?;

    // Note: we do NOT shut down the HLS server here.
    // It continues serving the completed segment files so the frontend can
    // seek through the full DVR buffer after recording ends.

    let Some(mut child) = lock(&manager.process, "process")?.take() else {
        log::debug!(
            "stop_live_capture: recording_path was set but no process — assuming \
             FFmpeg already exited and the on-disk file is whatever it left behind"
        );
        // Reset state so subsequent calls are no-ops.
        *lock(&manager.current_recording_path, "recording_path")? = None;
        *lock(&manager.needs_post_finalize, "needs_post_finalize")? = false;
        *lock(&manager.status, "status")? = CaptureStatus::Idle;
        return Ok(recording_path);
    };

    // Stop the atexit hook from double-killing a child that is already
    // being wound down via this graceful path.
    DBP_FFMPEG_PID.store(0, Ordering::SeqCst);

    // Graceful shutdown via SIGTERM (Unix) / 'q' on stdin (Windows). The
    // 10 s timeout (vs force_stop's 12 s) is the budget for FFmpeg to
    // flush mdat, write moov, and — for the network path — do its own
    // `+faststart` seek-back pass.
    log::info!("Sending graceful shutdown signal to FFmpeg...");
    let shutdown_result = shutdown_ffmpeg_with_grace(&mut child, Duration::from_secs(10));

    // Clear process state (HLS server and dir intentionally kept for DVR)
    *lock(&manager.current_recording_path, "recording_path")? = None;
    *lock(&manager.needs_post_finalize, "needs_post_finalize")? = false;
    *lock(&manager.status, "status")? = CaptureStatus::Idle;

    // Run the moov-relocation remux when either:
    //   - the session was a device (tee) recording, whose MP4 is
    //     moov-at-end after a graceful close (FFmpeg's MP4 muxer
    //     without `+faststart` writes moov at the end and doesn't do
    //     a seek-back pass), OR
    //   - we SIGKILLed FFmpeg mid-shutdown on the network path, so
    //     its own `+faststart` pass didn't get to finish.
    let should_remux = matches!(shutdown_result, ShutdownResult::Graceful) && needs_post
        || matches!(shutdown_result, ShutdownResult::Forced);
    if should_remux {
        if let Err(e) = finalize_fragmented_mp4(&recording_path) {
            log::warn!("stop_live_capture: MP4 remux failed: {e}");
        }
    }

    log::info!("Live capture stopped. Recording saved to: {recording_path}");
    Ok(recording_path)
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
/// Name kept as `finalize_fragmented_mp4` for historical continuity in
/// log lines and call sites; the actual operation no longer requires
/// the input to be a fragmented MP4 — `-c copy -movflags +faststart`
/// works on any well-formed MP4.
fn finalize_fragmented_mp4(path: &str) -> AppResult<()> {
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

    // Windows: hide the console window that would otherwise flash on spawn.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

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

/// Spawns a background thread that monitors the FFmpeg process.
///
/// If FFmpeg exits unexpectedly (non-zero exit status), the watchdog:
///   1. Emits a `live-capture-interrupted` Tauri event to the frontend
///      with a stderr summary so the user / auto-reconnect sees why.
///   2. Updates manager status to `Error`.
///   3. Tries `finalize_fragmented_mp4` on the recording — FFmpeg's own
///      `+faststart` pass almost certainly didn't run on a crash, so the
///      MP4 may be moov-at-end (recoverable) or truncated (not).
///   4. Deletes the file outright if it's below `MIN_USEFUL_MP4_BYTES`
///      (a moov-less stub from a crash before the first keyframe).
///
/// On a clean exit (`exit_status.success()` — e.g. source EOF reached
/// naturally) FFmpeg already ran its own faststart pass; the watchdog
/// leaves the file alone.
fn spawn_watchdog(
    process: Arc<Mutex<Option<Child>>>,
    status: Arc<Mutex<CaptureStatus>>,
    current_recording_path: Arc<Mutex<Option<String>>>,
    stderr_tail: StderrRing,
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
                    let is_stopping = status
                        .lock()
                        .ok()
                        .map(|s| matches!(*s, CaptureStatus::Stopping))
                        .unwrap_or(false);

                    if !is_stopping {
                        let tail = summarize_stderr(&stderr_tail);
                        let msg = if tail.is_empty() {
                            format!("FFmpeg exited unexpectedly (status: {exit_status})")
                        } else {
                            format!("FFmpeg exited unexpectedly (status: {exit_status}): {tail}")
                        };
                        log::error!("{msg}");

                        use tauri::Emitter;
                        let _ = app.emit("live-capture-interrupted", &msg);

                        if let Ok(mut s) = status.lock() {
                            *s = CaptureStatus::Error { message: msg };
                        }
                    }

                    *proc_guard = None;
                    // Drop the proc guard before doing the (potentially slow)
                    // remux so we don't hold the process lock while ffmpeg
                    // runs. The recording_path snapshot is taken on a fresh
                    // lock below.
                    drop(proc_guard);

                    // Snapshot the recording path AND clear it in one
                    // critical section so that any concurrent
                    // `stop_live_capture` call sees the state as
                    // "no active session" and bails early instead of
                    // racing us on the same file.
                    let recording_to_finalize = if let Ok(mut path) = current_recording_path.lock()
                    {
                        path.take()
                    } else {
                        None
                    };

                    if let Some(path) = recording_to_finalize {
                        let p = Path::new(&path);
                        if p.exists() {
                            // A file that's still smaller than a single
                            // fmp4 fragment header means FFmpeg died
                            // before any keyframe landed — finalize would
                            // run on essentially-empty bytes and leave a
                            // dud MP4 the project points to. Removing it
                            // forces reconnect to recreate the file from
                            // a clean state and avoids the "project mp4
                            // is 0 bytes" surprise the user reported.
                            const MIN_USEFUL_MP4_BYTES: u64 = 4 * 1024;
                            let file_len = std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
                            if file_len < MIN_USEFUL_MP4_BYTES {
                                log::warn!(
                                    "Watchdog: recording {path:?} is below the useful fmp4 \
                                     fragment threshold ({file_len} bytes) — removing the \
                                     empty stub so reconnect can restart cleanly"
                                );
                                let _ = std::fs::remove_file(p);
                            } else if !exit_status.success() {
                                // FFmpeg crashed (non-zero exit code) — its own
                                // `+faststart` pass almost certainly did not
                                // run, so the file may have moov-at-end or
                                // truncated mid-write. Try to recover via a
                                // remux pass; if it fails, the file stays as
                                // whatever FFmpeg left behind.
                                if let Err(e) = finalize_fragmented_mp4(&path) {
                                    log::warn!(
                                        "Watchdog: MP4 remux after crash failed for {path:?}: \
                                         {e} (file remains as-is)"
                                    );
                                }
                            }
                            // else: FFmpeg exited with success (e.g. source
                            // EOF) — its `+faststart` pass already produced a
                            // moov-at-front MP4. No remux needed.
                        }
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
    server_shutdown: Arc<Mutex<bool>>,
    hls_token: Arc<Mutex<Option<String>>>,
    stderr_tail: StderrRing,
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
            server_shutdown: Arc::new(Mutex::new(false)),
            hls_token: Arc::new(Mutex::new(None)),
            stderr_tail: Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_RING_CAPACITY))),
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
        if let Ok(mut shutdown) = self.server_shutdown.lock() {
            *shutdown = true;
        }
        if let Ok(mut process) = self.process.lock() {
            if let Some(mut child) = process.take() {
                shutdown_ffmpeg_with_grace(&mut child, Duration::from_secs(2));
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
    manager: tauri::State<'_, LivePreviewManager>,
) -> AppResult<NetworkPreviewSession> {
    // Sanity check the URL has a scheme we know FFmpeg can open. We don't
    // do a full URL parse — FFmpeg surfaces a clear error on bad inputs
    // and our error path will pipe its stderr back to the dialog.
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("Preview URL must not be empty".into()));
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("rtsp://")
        && !lower.starts_with("rtmp://")
        && !lower.starts_with("http://")
        && !lower.starts_with("https://")
        && !lower.starts_with("srt://")
    {
        return Err(AppError::Validation(format!(
            "Unsupported URL scheme: {trimmed}. Expected rtsp/rtmp/http/https/srt."
        )));
    }

    // Tear down any previous preview before starting fresh.
    manager.force_stop();
    *lock(&manager.server_shutdown, "preview shutdown")? = false;
    lock(&manager.stderr_tail, "preview stderr_tail")?.clear();

    let ffmpeg = get_ffmpeg_path()?;
    let port = find_available_port()?;
    let hls_dir = create_hls_temp_dir()?;
    let hls_m3u8 = hls_dir.join("live.m3u8");
    let hls_seg_pattern = hls_dir.join("seg%05d.ts");

    let token = uuid::Uuid::new_v4().to_string().replace('-', "");
    let hls_url = format!("http://127.0.0.1:{port}/live.m3u8?token={token}");
    *lock(&manager.hls_token, "preview token")? = Some(token);

    // Reuse the network input-arg builder so transport flags / timeouts
    // stay consistent with the real capture path.
    let input_args = build_network_input_args(trimmed);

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

    log::info!(
        "Starting FFmpeg network preview: {}",
        redact_url_userinfo(&format!("{cmd:?}"))
    );

    let mut child = cmd.spawn().map_err(|e| {
        log::error!("Failed to spawn preview FFmpeg: {e}");
        AppError::Internal(format!("Failed to start preview FFmpeg: {e}"))
    })?;

    DBP_PREVIEW_PID.store(child.id() as i32, Ordering::SeqCst);

    if let Some(stderr) = child.stderr.take() {
        drain_stderr(stderr, Arc::clone(&manager.stderr_tail));
    }

    start_hls_server(
        port,
        hls_dir.clone(),
        Arc::clone(&manager.server_shutdown),
        Arc::clone(&manager.hls_token),
    );

    let hls_dir_for_wait = hls_dir.clone();
    *lock(&manager.process, "preview process")? = Some(child);
    *lock(&manager.current_hls_dir, "preview hls_dir")? = Some(hls_dir);

    // Wait for the first segment to land before returning. If FFmpeg
    // dies during startup (bad URL, unreachable host, codec mismatch),
    // wait_for_m3u8 surfaces the stderr tail so the dialog can show
    // something actionable.
    if let Err(e) = wait_for_m3u8(
        &hls_m3u8,
        &hls_dir_for_wait,
        &manager.process,
        &manager.stderr_tail,
    ) {
        log::error!("Preview startup failed: {e}");
        manager.force_stop();
        return Err(e);
    }

    log::info!("Preview started — HLS on {hls_url}");

    Ok(NetworkPreviewSession { hls_url })
}

/// Stop the currently running network preview, if any. Safe to call
/// when nothing is running — returns `Ok(())` either way.
#[tauri::command]
#[specta]
pub async fn stop_network_preview(manager: tauri::State<'_, LivePreviewManager>) -> AppResult<()> {
    manager.force_stop();
    Ok(())
}

// ============================================================================
// Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_find_available_port() {
        let port = find_available_port().expect("Should find a port");
        assert!(port > 0, "Port should be positive");
        // Ensure we can bind to it (it was released)
        let listener = TcpListener::bind(format!("127.0.0.1:{port}"));
        assert!(listener.is_ok(), "Should be able to bind to the found port");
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
    #[cfg(target_os = "linux")]
    fn test_build_device_input_args_linux_adds_pulse_input() {
        // Linux uses a second input for audio (pulse) because v4l2 is
        // video-only — the audio map must reference input index 1.
        let (args, audio_map) = build_device_input_args("/dev/video0");
        assert!(args.contains(&"pulse".to_string()));
        assert_eq!(audio_map.as_deref(), Some("1:a:0?"));
    }

    #[test]
    fn test_build_network_input_args_rtsp() {
        let args = build_network_input_args("rtsp://camera.local/stream");
        assert!(
            args.contains(&"tcp".to_string()),
            "RTSP should use TCP transport"
        );
        assert!(args.contains(&"rtsp://camera.local/stream".to_string()));
    }

    #[test]
    fn test_build_network_input_args_http() {
        let args = build_network_input_args("http://example.com/live.m3u8");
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
            let args = build_network_input_args(url);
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
        let args = build_network_input_args("http://example.com/live.m3u8");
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
        let args = build_network_input_args("rtsp://camera.local/stream");
        assert!(!args.contains(&"-reconnect".to_string()));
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
    fn test_build_device_no_resolution_forced() {
        // Verify we don't force 1920x1080 anymore
        let (args, _) = build_device_input_args("0");
        assert!(
            !args.contains(&"1920x1080".to_string()),
            "Should not hardcode resolution — let device auto-negotiate"
        );
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn test_is_desk_view_camera_matches_localized_names() {
        // Cover the locales we explicitly ship + the global majors. If
        // this fails after macOS adds a new locale, extend PATTERNS.
        assert!(is_desk_view_camera("Desk View Camera"));
        assert!(is_desk_view_camera("MacBookPro-Schreibtischansicht-Kamera"));
        assert!(is_desk_view_camera("Caméra Vue Bureau"));
        assert!(is_desk_view_camera("Cámara Vista del escritorio"));
        assert!(is_desk_view_camera("Fotocamera Vista scrivania"));
        assert!(is_desk_view_camera("桌面视图摄像头"));
        assert!(is_desk_view_camera("桌面視圖相機"));
        assert!(is_desk_view_camera("デスクビューカメラ"));
        assert!(is_desk_view_camera("데스크 뷰 카메라"));
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn test_is_desk_view_camera_passes_through_normal_cameras() {
        assert!(!is_desk_view_camera("FaceTime HD Camera"));
        assert!(!is_desk_view_camera("MacBookPro-Kamera"));
        assert!(!is_desk_view_camera("USB Capture HDMI"));
        assert!(!is_desk_view_camera("Logitech BRIO"));
        // Continuity Camera (iPhone) — must still appear; users want it
        assert!(!is_desk_view_camera("Walter's iPhone"));
    }

    #[test]
    fn test_rewrite_playlist_appends_token_to_segments() {
        let playlist = concat!(
            "#EXTM3U\n",
            "#EXT-X-VERSION:3\n",
            "#EXTINF:2.000000,\n",
            "seg00000.ts\n",
            "#EXTINF:2.000000,\n",
            "seg00001.ts\n",
        );
        let rewritten = rewrite_playlist_with_token(playlist, "abc123");
        assert!(rewritten.contains("seg00000.ts?token=abc123"));
        assert!(rewritten.contains("seg00001.ts?token=abc123"));
        // Comments and tags must be preserved untouched
        assert!(rewritten.contains("#EXTM3U\n"));
        assert!(rewritten.contains("#EXTINF:2.000000,\n"));
    }

    #[test]
    fn test_rewrite_playlist_preserves_crlf_endings() {
        let playlist = "#EXTM3U\r\nseg00000.ts\r\n";
        let rewritten = rewrite_playlist_with_token(playlist, "xyz");
        // Token lands BEFORE the \r\n, not between CR and LF.
        assert!(rewritten.contains("seg00000.ts?token=xyz\r\n"));
    }

    #[test]
    fn test_rewrite_playlist_uses_ampersand_when_query_exists() {
        let playlist = "#EXTM3U\nseg00000.ts?foo=1\n";
        let rewritten = rewrite_playlist_with_token(playlist, "tok");
        assert!(rewritten.contains("seg00000.ts?foo=1&token=tok"));
    }

    #[test]
    fn test_hw_encoder_args_force_keyframes_for_hls_alignment() {
        // Regression guard: -keyint_min / -sc_threshold are libx264-only and
        // silently ignored by videotoolbox / nvenc. We rely on
        // -force_key_frames to align IDR frames with HLS segment boundaries.
        //
        // We force an IDR every 1 second to match `hls_time=1`, which is the
        // segment duration we picked to keep live latency around 2-3 s.
        let args = get_hw_encoder_args();
        assert!(
            args.contains(&"-force_key_frames".to_string()),
            "encoder args must force keyframes for HLS independent_segments"
        );
        assert!(
            args.iter().any(|a| a.starts_with("expr:gte(t,n_forced)")),
            "force_key_frames must use 1-second expr matching hls_time=1"
        );
        // GOP must match too — without -g 30 a clever encoder is free to skip
        // mid-second I-frames between our forced ones.
        let g_idx = args.iter().position(|a| a == "-g").expect("must set -g");
        assert_eq!(
            args[g_idx + 1],
            "30",
            "GOP must be 30 (1-second at 30fps) for hls_time=1"
        );
        assert!(
            args.contains(&"-pix_fmt".to_string()) && args.contains(&"yuv420p".to_string()),
            "yuv420p is required for WebView H.264 decode"
        );
    }

    #[test]
    fn test_hw_encoder_args_force_square_pixels_and_even_dims() {
        // Regression guard for the "stretched/zoomed live preview" bug —
        // capture cards (esp. dshow on Windows) advertise non-square SAR
        // which makes hls.js render the stream distorted unless we rewrite
        // SAR to 1:1 in the encoder. The scale filter also pins dims to even
        // numbers (H.264 requires it).
        let args = get_hw_encoder_args();
        let vf_idx = args
            .iter()
            .position(|a| a == "-vf")
            .expect("encoder args must include -vf for setsar normalisation");
        let vf_value = &args[vf_idx + 1];
        assert!(
            vf_value.contains("setsar=1"),
            "video filter must include setsar=1, got: {vf_value}"
        );
        assert!(
            vf_value.contains("trunc"),
            "video filter must round dims to even via trunc(...)*2, got: {vf_value}"
        );
    }

    #[test]
    fn test_hw_encoder_args_have_rate_control_ceiling() {
        // Regression guard: live capture must cap peak bitrate so HLS
        // segments stay predictable. Without -maxrate/-bufsize the encoder
        // can briefly spike to 20 Mbps+ on scene changes and stall hls.js.
        let args = get_hw_encoder_args();
        assert!(
            args.contains(&"-b:v".to_string()),
            "missing -b:v target bitrate"
        );
        assert!(
            args.contains(&"-maxrate".to_string()),
            "missing -maxrate ceiling"
        );
        assert!(
            args.contains(&"-bufsize".to_string()),
            "missing -bufsize VBV buffer"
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

    #[test]
    fn test_extract_token_parses_query() {
        assert_eq!(extract_token("/live.m3u8?token=abc"), Some("abc"));
        assert_eq!(extract_token("/live.m3u8?x=1&token=abc"), Some("abc"));
        assert_eq!(extract_token("/live.m3u8"), None);
    }
}
