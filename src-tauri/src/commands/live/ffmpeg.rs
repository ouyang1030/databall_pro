//! FFmpeg argument builders and stderr/HLS-startup helpers for the
//! live-capture pipeline.
//!
//! Two related concerns that share no state with the capture/preview
//! command bodies — splitting them out keeps `live.rs` focused on
//! lifecycle and lets these be unit-tested in isolation.
//!
//!   1. **Input arg builders** — platform-specific (`avfoundation` /
//!      `dshow` / `v4l2`) recipes for local devices and network streams,
//!      plus hardware encoder negotiation.
//!   2. **Process plumbing** — stderr drain to the diagnostic ring,
//!      M3U8 readiness polling that gates the start_live_capture
//!      response on FFmpeg actually producing the first segment.
//!
//! Constants like `STDERR_RING_CAPACITY` / `M3U8_READY_TIMEOUT` /
//! `MIN_SEGMENT_BYTES` stay in `live.rs` because they're also used by
//! the capture command bodies; we pull them through `super::`.

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Child;
#[cfg(target_os = "windows")]
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use super::{
    push_stderr_line, summarize_stderr, StderrRing, M3U8_READY_TIMEOUT, MIN_SEGMENT_BYTES,
};
#[cfg(target_os = "windows")]
use crate::commands::video::get_ffmpeg_path;
use crate::error::{AppError, AppResult};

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
pub(super) fn build_device_input_args(device_id: &str) -> (Vec<String>, Option<String>) {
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
/// Returns true if `s` contains a CR or LF byte. Used to reject HTTP header
/// keys/values that would otherwise let an attacker append additional
/// request lines via FFmpeg's `-headers` blob — see the SECURITY note in
/// [`build_network_input_args`].
pub(super) fn header_part_has_crlf(s: &str) -> bool {
    s.contains('\r') || s.contains('\n')
}

/// Replaces CR/LF with `\\r` / `\\n` so a dropped header's name is safe to
/// embed in a log line — otherwise the very smuggling we rejected would
/// turn the log file into another injection sink for any reader piping
/// logs into a CRLF-sensitive consumer (Loki, Splunk, journald TSV).
fn sanitize_for_log(s: &str) -> String {
    s.replace('\r', "\\r").replace('\n', "\\n")
}

pub(super) fn build_network_input_args(
    url: &str,
    headers: Option<&std::collections::HashMap<String, String>>,
) -> Vec<String> {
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
        ]);

        // HTTP-only header flags. `-user_agent` and `-referer` get
        // dedicated options because FFmpeg's avformat layer reads them
        // before constructing the request, while everything else is
        // packed into one CRLF-joined `-headers` blob. Order matters:
        // these MUST come before `-i`, otherwise FFmpeg scopes them to
        // a downstream output and silently sends no extra headers.
        //
        // SECURITY: every key and value is rejected if it contains CR or
        // LF. The headers map is sourced from page JS in the Web Player
        // flow, and a smuggled "\r\n" inside any value would let an
        // attacker inject arbitrary HTTP request lines into the FFmpeg
        // GET — request-smuggling / Host-header poisoning / Authorization
        // forgery, depending on the upstream proxy. Silently dropping is
        // the right disposition: a benign page would never produce CRLF
        // in a UA / Referer / Cookie, so the only thing this rule blocks
        // is the attack.
        if let Some(hdrs) = headers {
            let mut user_agent: Option<&String> = None;
            let mut referer: Option<&String> = None;
            let mut extra: Vec<(&String, &String)> = Vec::new();
            for (k, v) in hdrs {
                if header_part_has_crlf(k) || header_part_has_crlf(v) {
                    log::warn!(
                        "build_network_input_args: dropping header with CRLF in name or value (name='{}')",
                        sanitize_for_log(k)
                    );
                    continue;
                }
                match k.to_ascii_lowercase().as_str() {
                    "user-agent" => user_agent = Some(v),
                    "referer" | "referrer" => referer = Some(v),
                    _ => extra.push((k, v)),
                }
            }
            if let Some(ua) = user_agent {
                args.extend(["-user_agent".to_string(), ua.clone()]);
            }
            if let Some(r) = referer {
                args.extend(["-referer".to_string(), r.clone()]);
            }
            if !extra.is_empty() {
                // Deterministic order so logs / tests are stable.
                extra.sort_by(|a, b| a.0.cmp(b.0));
                let mut blob = String::new();
                for (k, v) in extra {
                    blob.push_str(k);
                    blob.push_str(": ");
                    blob.push_str(v);
                    blob.push_str("\r\n");
                }
                args.extend(["-headers".to_string(), blob]);
            }
        }

        args.extend(["-i".to_string(), url.to_string()]);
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
pub(super) fn get_hw_encoder_args() -> Vec<String> {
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
pub(super) fn is_ffmpeg_progress_line(line: &str) -> bool {
    line.contains("frame=") && line.contains("bitrate=")
}

/// Spawn a background thread that continuously drains FFmpeg's stderr into the
/// manager's ring buffer. Without this, stderr would eventually fill its pipe
/// buffer and block FFmpeg from writing further — which can stall encoding or
/// mask the root-cause error when the process crashes.
///
/// Progress-bar lines (`frame=… bitrate=…`) are dropped — see
/// `is_ffmpeg_progress_line` for why.
pub(super) fn drain_stderr(stderr: std::process::ChildStderr, tail: StderrRing) {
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
pub(super) fn wait_for_m3u8(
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
pub(super) fn find_first_ready_segment(
    m3u8: &Path,
    hls_dir: &Path,
    min_size: u64,
) -> Option<PathBuf> {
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
