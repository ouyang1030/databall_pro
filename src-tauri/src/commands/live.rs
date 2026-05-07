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

/// Signal-safe atexit callback: SIGKILL the tracked FFmpeg child if one is
/// still alive. Keep this body minimal — it runs in libc's atexit context
/// during process shutdown, where most Rust/Tokio/Tauri machinery is either
/// gone or unsafe to touch.
#[cfg(unix)]
extern "C" fn kill_ffmpeg_on_exit() {
    let pid = DBP_FFMPEG_PID.swap(0, Ordering::SeqCst);
    if pid > 0 {
        // SAFETY: libc::kill with a non-zero pid is safe; the worst case is
        // ESRCH (child already gone) which we ignore.
        unsafe {
            libc::kill(pid, libc::SIGKILL);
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
        }
    }

    /// Kill the FFmpeg process and shut down the HLS server (used during app exit).
    ///
    /// Tries a brief graceful shutdown first (write `q` to FFmpeg's stdin) so
    /// the muxer can flush trailing fragment metadata to disk. Without this,
    /// the recorded MP4 ends mid-fragment and players like QuickTime / Windows
    /// Media Player refuse to open it (only the looser ones — VLC, FFmpeg's
    /// own demuxer — accept it). Then SIGKILLs as a hard fallback.
    ///
    /// Finally runs `finalize_fragmented_mp4` on the recording so the file on
    /// disk is a moov-at-front standard MP4 by the time the app fully exits.
    /// All steps are best-effort: app shutdown must not block on any of them.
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

        if let Ok(mut process) = self.process.lock() {
            if let Some(mut child) = process.take() {
                shutdown_ffmpeg_with_grace(&mut child, Duration::from_secs(2));
            }
        }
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

        // Best-effort: produce a moov-at-front standard MP4. Skip silently if
        // there was no recording, the file is missing, or the remux fails —
        // the original fragmented file is still on disk in that case.
        if let Some(path) = recording_path {
            if Path::new(&path).exists() {
                if let Err(e) = finalize_fragmented_mp4(&path) {
                    log::warn!(
                        "force_stop: MP4 finalize failed (file remains as fragmented MP4): {e}"
                    );
                }
            }
        }
    }
}

/// Send `q` to FFmpeg's stdin and wait up to `timeout` for clean exit, then
/// SIGKILL as a fallback. Reused by `force_stop` and other shutdown paths so
/// the trailing-fragment-flush behaviour is consistent.
fn shutdown_ffmpeg_with_grace(child: &mut Child, timeout: Duration) {
    // Write 'q' to stdin — FFmpeg's standard "quit cleanly" signal.
    let graceful = child
        .stdin
        .as_mut()
        .map(|stdin| stdin.write_all(b"q").is_ok() && stdin.flush().is_ok())
        .unwrap_or(false);

    if graceful {
        let start = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(_)) => return,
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
        log::warn!("FFmpeg stdin unavailable for graceful shutdown, force-killing");
    }

    let _ = child.kill();
    let _ = child.wait();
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
/// The input device id may be a video-only index (e.g. "0") or a combined
/// video:audio index (e.g. "0:1"). Pixel format / video size are intentionally
/// NOT forced — letting avfoundation / dshow / v4l2 auto-negotiate with the
/// device avoids "Selected pixel format is not supported" startup failures on
/// cameras that don't advertise the usual uyvy422 / nv12 format.
fn build_device_input_args(device_id: &str) -> Vec<String> {
    #[cfg(target_os = "macos")]
    {
        vec![
            "-f".to_string(),
            "avfoundation".to_string(),
            "-framerate".to_string(),
            "30".to_string(),
            "-i".to_string(),
            device_id.to_string(),
        ]
    }

    #[cfg(target_os = "windows")]
    {
        vec![
            "-f".to_string(),
            "dshow".to_string(),
            "-framerate".to_string(),
            "30".to_string(),
            "-i".to_string(),
            format!("video={device_id}"),
        ]
    }

    #[cfg(target_os = "linux")]
    {
        vec![
            "-f".to_string(),
            "v4l2".to_string(),
            "-framerate".to_string(),
            "30".to_string(),
            "-i".to_string(),
            device_id.to_string(),
        ]
    }
}

/// Build FFmpeg input arguments for a network stream.
/// Adds a 10-second connection timeout so the app doesn't hang indefinitely
/// when the remote host is unreachable or slow to respond.
fn build_network_input_args(url: &str) -> Vec<String> {
    const TIMEOUT_US: &str = "10000000"; // 10 seconds in microseconds

    if url.starts_with("rtsp://") {
        vec![
            "-rtsp_transport".to_string(),
            "tcp".to_string(),
            // Socket-level timeout (microseconds) — most RTSP implementations honour this
            "-stimeout".to_string(),
            TIMEOUT_US.to_string(),
            "-i".to_string(),
            url.to_string(),
        ]
    } else {
        // RTMP, HLS, HTTP — FFmpeg auto-detects; use generic timeout (microseconds)
        vec![
            "-timeout".to_string(),
            TIMEOUT_US.to_string(),
            "-i".to_string(),
            url.to_string(),
        ]
    }
}

/// Get the platform-appropriate hardware-accelerated encoder, falling back to libx264.
///
/// All variants output 8-bit 4:2:0 chroma (`yuv420p`) with a 2-second key-frame
/// interval aligned to `hls_time=2`. Both are REQUIRED for:
///   - Browser / WebView decoding (WebKit only reliably plays yuv420p H.264).
///   - HLS segment boundaries starting on an IDR frame (otherwise hls.js cannot
///     independently decode a segment and reports duration≈0, width=0, height=0).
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
    // -force_key_frames  → encoder-agnostic IDR interval. -keyint_min and
    //                      -sc_threshold only work on libx264, so on
    //                      videotoolbox / nvenc the encoder was free to skip
    //                      keyframes between our 2-second segment boundaries.
    //                      The expr form inserts an IDR at t = 0, 2, 4, …
    //                      which aligns exactly with hls_time=2.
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
            "60".to_string(),
            "-force_key_frames".to_string(),
            "expr:gte(t,n_forced*2)".to_string(),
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
        let ffmpeg = get_ffmpeg_path()?;
        // On macOS: ffmpeg -f avfoundation -list_devices true -i ""
        // This prints device list to stderr and exits with error (expected)
        let output = Command::new(&ffmpeg)
            .args(["-f", "avfoundation", "-list_devices", "true", "-i", ""])
            .output()
            .map_err(|e| AppError::Internal(format!("Failed to list devices: {e}")))?;

        let stderr = String::from_utf8_lossy(&output.stderr);
        log::debug!("Device discovery output:\n{stderr}");

        // Parse lines like:
        // [AVFoundation indev @ 0x...] [0] FaceTime HD Camera
        // [AVFoundation indev @ 0x...] [1] USB Capture HDMI
        // Regex matches lines like:
        //   [AVFoundation indev @ 0x7f...] [0] FaceTime HD Camera
        // Capture group 1 = device index, group 2 = device name.
        let device_re = Regex::new(r"\]\s*\[(\d+)\]\s*(.+)$").expect("valid regex");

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
                    if !name.is_empty() && !name.contains("Capture screen") {
                        devices.push(CameraDevice {
                            id: idx,
                            name,
                            is_video: true,
                        });
                    }
                }
            }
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

/// Spawn a background thread that continuously drains FFmpeg's stderr into the
/// manager's ring buffer. Without this, stderr would eventually fill its pipe
/// buffer and block FFmpeg from writing further — which can stall encoding or
/// mask the root-cause error when the process crashes.
fn drain_stderr(stderr: std::process::ChildStderr, tail: StderrRing) {
    thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for line in reader.lines() {
            match line {
                Ok(l) => {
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
/// Launches FFmpeg as a child process with dual outputs:
/// 1. Fragmented MP4 recording to `output_path` (crash-resilient via frag_keyframe)
/// 2. HLS segments + playlist in a temp dir, served via an internal HTTP server
///    on a dynamic port (token-authenticated).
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

    // Build input args based on source type
    let input_args = match &source {
        CaptureSource::LocalDevice { device_id } => build_device_input_args(device_id),
        CaptureSource::NetworkStream { url } => build_network_input_args(url),
    };

    let mut cmd = Command::new(&ffmpeg);
    cmd.arg("-y"); // overwrite

    for arg in &input_args {
        cmd.arg(arg);
    }

    // Optional video/audio mapping — devices without audio (or network streams
    // without an audio track) would otherwise fail with "Stream map '0:a' matches no streams".
    cmd.args(["-map", "0:v:0?", "-map", "0:a:0?"]);

    match &source {
        CaptureSource::NetworkStream { .. } => {
            // Network streams are already encoded; remux instead of re-encoding.
            cmd.args(["-c:v", "copy", "-c:a", "aac"]);
        }
        CaptureSource::LocalDevice { .. } => {
            for arg in &get_hw_encoder_args() {
                cmd.arg(arg);
            }
            cmd.args(["-c:a", "aac", "-b:a", "128k"]);
        }
    }

    // Tee: MP4 recording + HLS segments.
    // - hls_list_size=0 → keep ALL segments in the playlist (full DVR history).
    // - hls_flags=independent_segments → each segment is independently decodable.
    // - hls_time=2 aligns with the encoder's -g 60 @ 30 fps so every segment
    //   begins on an IDR frame.
    cmd.arg("-f").arg("tee");
    let mp4_path = output_path.replace('\\', "/"); // forward slashes for tee muxer
    let seg_str = hls_seg_pattern.to_string_lossy().replace('\\', "/");
    let m3u8_str = hls_m3u8.to_string_lossy().replace('\\', "/");
    // MP4 movflags rationale:
    // - `frag_keyframe`     → start a new fragment on every keyframe so the
    //                         file remains decodable even if FFmpeg is killed
    //                         mid-write (every closed fragment is a complete,
    //                         independently-decodable unit).
    // - `empty_moov`        → write the moov atom up front with no sample
    //                         info, so the file is "playable as it grows".
    //                         Required by `frag_keyframe` for streaming muxers.
    // - `default_base_moof` → emit `default-base-is-moof` flag so each moof's
    //                         tfhd uses the moof start as the base offset.
    //                         Improves reader compatibility (Windows Media
    //                         Player / native Media Foundation) on partially
    //                         finalized fragmented MP4.
    // - NOTE: `+faststart` is NOT compatible with fragmented MP4 — it tries
    //   to relocate the moov atom on close, which contradicts `empty_moov`'s
    //   "moov is already at the front" guarantee. We previously had it set
    //   here and FFmpeg silently ignored it; on cleanup we run a separate
    //   remux pass (`finalize_fragmented_mp4`) which handles faststart safely.
    let tee_map = format!(
        "[f=mp4:movflags=+frag_keyframe+empty_moov+default_base_moof]{mp4_path}|\
         [f=hls:hls_time=2:hls_list_size=0:hls_flags=independent_segments:hls_segment_filename={seg_str}]{m3u8_str}"
    );
    cmd.arg(tee_map);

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
fn rollback_startup(manager: &LiveStreamManager) {
    DBP_FFMPEG_PID.store(0, Ordering::SeqCst);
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
}

/// Stop the current live capture session.
///
/// Sends 'q' to FFmpeg stdin for graceful shutdown, ensuring the MP4
/// file's moov atom is properly written. Falls back to kill if 'q' fails.
///
/// Returns the path to the completed recording file.
#[tauri::command]
#[specta]
pub async fn stop_live_capture(manager: tauri::State<'_, LiveStreamManager>) -> AppResult<String> {
    let recording_path = lock(&manager.current_recording_path, "recording_path")?
        .clone()
        .ok_or_else(|| AppError::Validation("No live capture is currently running.".to_string()))?;

    *lock(&manager.status, "status")? = CaptureStatus::Stopping;

    // Note: we do NOT shut down the HLS server here.
    // It continues serving the completed segment files so the frontend can
    // seek through the full DVR buffer after recording ends.

    let mut child = lock(&manager.process, "process")?
        .take()
        .ok_or_else(|| AppError::Validation("No live capture process found.".to_string()))?;

    // Stop the atexit hook from double-killing a child that is already
    // being wound down via this graceful path.
    DBP_FFMPEG_PID.store(0, Ordering::SeqCst);

    // Graceful shutdown via shared helper: write 'q' to stdin, wait up to 10s
    // for clean exit, then SIGKILL as a fallback. The longer timeout (vs
    // force_stop's 2s) reflects that a user-initiated stop can wait for the
    // muxer to fully flush trailing fragments — we're not racing app exit.
    log::info!("Sending graceful shutdown signal to FFmpeg...");
    shutdown_ffmpeg_with_grace(&mut child, Duration::from_secs(10));

    // Clear process state (HLS server and dir intentionally kept for DVR)
    *lock(&manager.current_recording_path, "recording_path")? = None;
    *lock(&manager.status, "status")? = CaptureStatus::Idle;

    // Remux the fragmented MP4 into a standard moov-at-front file. The tee
    // muxer writes `+frag_keyframe+empty_moov`, which WebKit's asset://
    // protocol plays unreliably (usually as a single black frame — the
    // reason re-opening a just-recorded live project looked broken).
    // Best-effort: on failure we keep the original fragmented file so the
    // user still has *something* on disk.
    if let Err(e) = finalize_fragmented_mp4(&recording_path) {
        log::warn!("MP4 finalization failed, leaving fragmented file in place: {e}");
    }

    log::info!("Live capture stopped. Recording saved to: {recording_path}");
    Ok(recording_path)
}

/// Rewrite a fragmented MP4 (from the tee muxer's `+empty_moov+frag_keyframe`
/// output) into a standard MP4 with a complete moov atom at the head. The
/// source is replaced in place via a sibling temp file and atomic rename, so
/// any concurrent reader either sees the old fragmented file or the new
/// finalized one — never a half-written copy.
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
/// If FFmpeg exits unexpectedly, it emits a Tauri event to the frontend with
/// the recent stderr tail for diagnostics, updates manager status, AND runs
/// `finalize_fragmented_mp4` on the recording so the partial file on disk
/// becomes a moov-at-front standard MP4. Without this finalization, an
/// FFmpeg crash mid-recording (or a network reconnect that spawns a new
/// session) leaves an unfinalized fragmented MP4 that QuickTime / Windows
/// Media Player refuse to open.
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

                    let recording_to_finalize = current_recording_path
                        .lock()
                        .ok()
                        .and_then(|guard| guard.clone());

                    if let Some(path) = recording_to_finalize {
                        if Path::new(&path).exists() {
                            if let Err(e) = finalize_fragmented_mp4(&path) {
                                log::warn!(
                                    "Watchdog: MP4 finalize failed for {path:?}: {e} \
                                     (file remains as fragmented MP4)"
                                );
                            }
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
        let args = build_device_input_args("0");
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
        let args = build_device_input_args("0");
        assert!(
            !args.contains(&"1920x1080".to_string()),
            "Should not hardcode resolution — let device auto-negotiate"
        );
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
        let args = get_hw_encoder_args();
        assert!(
            args.contains(&"-force_key_frames".to_string()),
            "encoder args must force keyframes for HLS independent_segments"
        );
        assert!(
            args.iter().any(|a| a.starts_with("expr:gte(t,n_forced*2)")),
            "force_key_frames must use 2-second expr matching hls_time=2"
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
