//! Live video capture commands
//!
//! Manages FFmpeg-based live video capture from both:
//! - Local devices (USB/HDMI capture cards via avfoundation/dshow/v4l2)
//! - Network streams (RTSP/RTMP/HLS URLs)
//!
//! Architecture: FFmpeg runs as a child process producing dual output:
//! 1. High-quality recording to disk (fragmented MP4 for crash resilience)
//! 2. Low-latency MPEG-TS stream to stdout, piped through a Rust HTTP server

use crate::commands::video::{get_ffmpeg_path, get_ytdlp_path};
use crate::error::{AppError, AppResult};
use crate::utils::path::validate_parent_path;
use crate::utils::redact::redact_url_userinfo;
use serde::{Deserialize, Serialize};
use specta::{specta, Type};
use std::collections::{HashMap, VecDeque};
use std::fs::File;
#[cfg(not(unix))]
use std::io::Write;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

// PID statics + the atexit handler live in their own module so the
// signal-safety contract stays visually obvious — see live/pid.rs.
mod pid;
pub use pid::{install_exit_handler, DBP_FFMPEG_PID, DBP_PREVIEW_PID};

// HLS-over-HTTP server for the live preview pipeline — token-gated
// playlist + segment streaming.  See live/hls_server.rs.
mod hls_server;
#[cfg(test)]
use hls_server::rewrite_playlist_with_token;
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
    build_device_input_args, build_network_input_args, drain_stderr, get_hw_encoder_args,
    wait_for_m3u8,
};
// Used by the inline test module to exercise progress-line + segment-
// readiness helpers without exposing them from the public surface.
#[cfg(test)]
use ffmpeg::{find_first_ready_segment, is_ffmpeg_progress_line};

/// Maximum number of recent stderr lines retained for crash diagnostics.
const STDERR_RING_CAPACITY: usize = 200;

/// Maximum time to wait for FFmpeg to produce the first HLS segment before
/// returning an error. Device startup (avfoundation + videotoolbox init +
/// camera warm-up) can take several seconds, then the encoder still has to
/// produce a full 2-second segment before FFmpeg commits it to the playlist.
pub(super) const M3U8_READY_TIMEOUT: Duration = Duration::from_secs(15);

/// Minimum size of the first HLS segment file before we consider the
/// playlist "ready". FFmpeg's HLS muxer only writes a segment's
/// `#EXTINF:` / URI pair AFTER closing the segment, so in practice the
/// file is always fully flushed by the time we see it — this threshold
/// just guards against the unlikely race of peeking mid-flush.
pub(super) const MIN_SEGMENT_BYTES: u64 = 8 * 1024;

/// Chunk size used when streaming HLS responses from disk.
const STREAM_CHUNK_BYTES: usize = 64 * 1024;

/// Helper that locks a `Mutex` and converts poisoning into an `AppError`.
fn lock<'a, T>(m: &'a Mutex<T>, label: &str) -> AppResult<MutexGuard<'a, T>> {
    m.lock().map_err(|e: PoisonError<MutexGuard<'a, T>>| {
        AppError::Internal(format!("Lock poisoned ({label}): {e}"))
    })
}

// ============================================================================
// Types
// ============================================================================

/// The type of live capture source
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
    proxy_params: Arc<Mutex<Option<ProxyParams>>>,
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
            proxy_params: Arc::new(Mutex::new(None)),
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
pub(super) fn push_stderr_line(tail: &StderrRing, line: String) {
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

// ============================================================================
// Tauri Commands
// ============================================================================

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
fn is_hls_playlist_url(url_str: &str) -> bool {
    if let Ok(parsed) = url::Url::parse(url_str) {
        if parsed.scheme() == "http" || parsed.scheme() == "https" {
            let path = parsed.path().to_ascii_lowercase();
            return path.contains(".m3u8") || path.contains("manifest/hls");
        }
    }
    false
}

/// True if a detected network stream belongs to YouTube — either a
/// youtube.com / youtu.be page URL or a googlevideo.com manifest/segment URL.
///
/// YouTube binds its HLS manifests to the playback session (PO token / nsig),
/// so the CDN returns `403 Forbidden` for every segment when FFmpeg fetches
/// them directly from the captured manifest. We detect these and re-resolve a
/// fetchable URL through yt-dlp instead.
fn is_youtube_stream(url_str: &str) -> bool {
    url::Url::parse(url_str)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .map(|h| {
            h.contains("googlevideo.com")
                || h == "youtube.com"
                || h.ends_with(".youtube.com")
                || h == "youtu.be"
        })
        .unwrap_or(false)
}

/// Extract the YouTube video id, preferring a googlevideo manifest's
/// `/id/<VIDEOID>.<part>` path segment, then a `v=` query param on the URL,
/// then the same on the captured `Referer` (the watch page).
fn youtube_video_id(url_str: &str, referer: Option<&str>) -> Option<String> {
    let parsed = url::Url::parse(url_str).ok()?;

    if let Some(segs) = parsed.path_segments() {
        let segs: Vec<&str> = segs.collect();
        if let Some(pos) = segs.iter().position(|s| *s == "id") {
            if let Some(id_seg) = segs.get(pos + 1) {
                let id = id_seg.split('.').next().unwrap_or(id_seg);
                if !id.is_empty() {
                    return Some(id.to_string());
                }
            }
        }
    }

    if let Some((_, v)) = parsed.query_pairs().find(|(k, _)| k == "v") {
        return Some(v.into_owned());
    }

    referer
        .and_then(|r| url::Url::parse(r).ok())
        .and_then(|ru| {
            ru.query_pairs()
                .find(|(k, _)| k == "v")
                .map(|(_, v)| v.into_owned())
        })
}

/// Resolve a fetchable HLS manifest URL for a YouTube live stream via yt-dlp.
///
/// yt-dlp performs the full player handshake (client negotiation, JS-challenge
/// / nsig solving) and `-g` prints a manifest URL whose segments are absolute
/// and fetchable, which we hand straight to FFmpeg — no local proxy needed.
fn resolve_youtube_url(source_url: &str, referer: Option<&str>) -> AppResult<String> {
    let ytdlp = get_ytdlp_path()?;
    let video_id = youtube_video_id(source_url, referer).ok_or_else(|| {
        AppError::Validation(
            "Could not determine the YouTube video id from the detected stream".to_string(),
        )
    })?;
    let watch_url = format!("https://www.youtube.com/watch?v={video_id}");
    log::info!("Resolving YouTube live stream via yt-dlp: {watch_url}");

    let output = Command::new(&ytdlp)
        .args([
            "--no-warnings",
            "--no-playlist",
            "--socket-timeout",
            "20",
            "-f",
            "best",
            "-g",
            &watch_url,
        ])
        .output()
        .map_err(|e| AppError::Internal(format!("Failed to run yt-dlp: {e}")))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let mut lines: Vec<&str> = stderr.lines().filter(|l| !l.trim().is_empty()).collect();
        let tail = lines.split_off(lines.len().saturating_sub(4)).join("; ");
        return Err(AppError::Internal(format!(
            "yt-dlp could not resolve the YouTube stream: {tail}"
        )));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    stdout
        .lines()
        .map(str::trim)
        .find(|l| l.starts_with("http"))
        .map(str::to_string)
        .ok_or_else(|| AppError::Internal("yt-dlp returned no stream URL".to_string()))
}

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
    *lock(&manager.hls_token, "hls_token")? = Some(token.clone());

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

    // YouTube live streams: the captured manifest is player-session-bound and
    // the CDN 403s its segments when FFmpeg fetches them directly. Re-resolve to
    // a fetchable manifest via yt-dlp and feed that to FFmpeg directly — its
    // segment URLs are absolute, so the relative-URL HLS proxy isn't needed.
    let mut youtube_direct = false;
    let source = match source {
        CaptureSource::NetworkStream { url, headers } if is_youtube_stream(&url) => {
            let referer = headers
                .as_ref()
                .and_then(|h| h.get("Referer"))
                .map(String::as_str);
            let resolved = resolve_youtube_url(&url, referer).inspect_err(|_| {
                if let Ok(mut s) = manager.status.lock() {
                    *s = CaptureStatus::Idle;
                }
            })?;
            log::info!("YouTube live resolved via yt-dlp; bypassing HLS proxy");
            youtube_direct = true;
            CaptureSource::NetworkStream {
                url: resolved,
                headers,
            }
        }
        other => other,
    };

    // Populate proxy parameters in LiveStreamManager if it's an HLS NetworkStream
    if let CaptureSource::NetworkStream { url, headers } = &source {
        if is_hls_playlist_url(url) && !youtube_direct {
            *lock(&manager.proxy_params, "proxy_params")? = Some(ProxyParams {
                remote_url: url.clone(),
                headers: headers.clone().unwrap_or_default(),
                port,
                token: token.clone(),
            });
        } else {
            *lock(&manager.proxy_params, "proxy_params")? = None;
        }
    } else {
        *lock(&manager.proxy_params, "proxy_params")? = None;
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
        CaptureSource::NetworkStream { url, headers } => {
            if is_hls_playlist_url(url) && !youtube_direct {
                let proxy_url =
                    format!("http://127.0.0.1:{port}/proxy_playlist.m3u8?token={token}");
                log::info!("Routing HLS playlist capture through local proxy: {proxy_url}");
                (
                    build_network_input_args(&proxy_url, headers.as_ref()),
                    Some("0:a:0?".to_string()),
                )
            } else {
                (
                    build_network_input_args(url, headers.as_ref()),
                    Some("0:a:0?".to_string()),
                )
            }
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
        Arc::clone(&manager.proxy_params),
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
    let input_args = build_network_input_args(trimmed, None);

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
        Arc::new(Mutex::new(None)),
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
        let args = build_network_input_args("rtsp://camera.local/stream", None);
        assert!(
            args.contains(&"tcp".to_string()),
            "RTSP should use TCP transport"
        );
        assert!(args.contains(&"rtsp://camera.local/stream".to_string()));
    }

    #[test]
    fn test_build_network_input_args_http() {
        let args = build_network_input_args("http://example.com/live.m3u8", None);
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
            let args = build_network_input_args(url, None);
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
        let args = build_network_input_args("http://example.com/live.m3u8", None);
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
        let args = build_network_input_args("rtsp://camera.local/stream", None);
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

        let args = build_network_input_args("https://cdn.example.com/live.m3u8", Some(&headers));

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

        let args = build_network_input_args("https://cdn.example.com/live.m3u8", Some(&headers));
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

        let args = build_network_input_args("https://cdn.example.com/live.m3u8", Some(&headers));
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
        let args = build_network_input_args("rtsp://camera.local/stream", Some(&headers));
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
    fn test_build_device_no_resolution_forced() {
        // Verify we don't force 1920x1080 anymore
        let (args, _) = build_device_input_args("0");
        assert!(
            !args.contains(&"1920x1080".to_string()),
            "Should not hardcode resolution — let device auto-negotiate"
        );
    }

    // Tests for `is_desk_view_camera` moved into live/devices.rs.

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

    // Tests for `extract_token` moved to live/hls_server.rs with the
    // function itself.

    #[test]
    fn test_is_youtube_stream_matches_google_and_youtube_hosts() {
        // googlevideo manifest (what the Web Player hook captures) and the
        // youtube page hosts must all route to the yt-dlp resolver.
        assert!(is_youtube_stream(
            "https://manifest.googlevideo.com/api/manifest/hls_playlist/expire/1/id/abc.2/itag/91/playlist/index.m3u8"
        ));
        assert!(is_youtube_stream(
            "https://rr1---sn-h0jeln7l.googlevideo.com/videoplayback/id/abc.2/itag/91/file/seg.ts"
        ));
        assert!(is_youtube_stream("https://www.youtube.com/watch?v=abc"));
        assert!(is_youtube_stream("https://m.youtube.com/watch?v=abc"));
        assert!(is_youtube_stream("https://youtu.be/abc"));
        // Unrelated CDNs must NOT be diverted to yt-dlp.
        assert!(!is_youtube_stream("https://cdn.example.com/live.m3u8"));
        assert!(!is_youtube_stream(
            "https://notyoutube.com.evil.example/live.m3u8"
        ));
    }

    #[test]
    fn test_youtube_video_id_prefers_googlevideo_id_segment() {
        // The `/id/<VIDEOID>.<part>` path segment is the most reliable source
        // — the `.2` stream-part suffix must be stripped.
        let url = "https://manifest.googlevideo.com/api/manifest/hls_playlist/expire/1/id/ogFlhfQD2KE.2/itag/91/playlist/index.m3u8";
        assert_eq!(youtube_video_id(url, None).as_deref(), Some("ogFlhfQD2KE"));
    }

    #[test]
    fn test_youtube_video_id_falls_back_to_referer_v_param() {
        // When the source URL carries no `/id/` segment (e.g. a bare watch
        // URL was captured), fall back to the `v=` param on URL then Referer.
        assert_eq!(
            youtube_video_id("https://www.youtube.com/watch?v=ogFlhfQD2KE", None).as_deref(),
            Some("ogFlhfQD2KE")
        );
        assert_eq!(
            youtube_video_id(
                "https://example.com/no-id-here.m3u8",
                Some("https://m.youtube.com/watch?v=fromReferer")
            )
            .as_deref(),
            Some("fromReferer")
        );
    }
}
