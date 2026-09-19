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
#[cfg(any(target_os = "windows", target_os = "linux"))]
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use super::{
    push_stderr_line, summarize_stderr, StderrRing, M3U8_READY_TIMEOUT, MIN_SEGMENT_BYTES,
};
#[cfg(any(target_os = "windows", target_os = "linux"))]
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
        linux_device_input_args(device_id, pulse_input_available())
    }
}

/// Linux: v4l2 video, plus PulseAudio's default source as a second input when
/// the FFmpeg we run has a pulse input at all.
///
/// v4l2 is video-only, so audio needs its own input, and PulseAudio (or
/// PipeWire's pulse server) is the default on every mainstream desktop distro
/// — `-i default` follows the source the user picked in their settings. But
/// the bundled FFmpeg is built with `--disable-autodetect` and without
/// libpulse, so it has no `pulse` input: appending `-f pulse` unconditionally
/// made every Linux device capture fail at startup with "Unknown input
/// format". Without one, the recording is video-only and says so in the log.
#[cfg(any(target_os = "linux", test))]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(super) fn linux_device_input_args(
    device_id: &str,
    pulse_available: bool,
) -> (Vec<String>, Option<String>) {
    let mut args = vec![
        "-f".to_string(),
        "v4l2".to_string(),
        "-framerate".to_string(),
        "30".to_string(),
        "-i".to_string(),
        device_id.to_string(),
    ];
    if !pulse_available {
        log::warn!("This FFmpeg has no PulseAudio input — recording video only");
        return (args, None);
    }
    args.extend([
        "-f".to_string(),
        "pulse".to_string(),
        "-thread_queue_size".to_string(),
        "1024".to_string(),
        "-i".to_string(),
        "default".to_string(),
    ]);
    (args, Some("1:a:0?".to_string()))
}

/// Whether the FFmpeg we run lists `pulse` among its input devices. Asked
/// once per process: the binary does not change while the app runs.
#[cfg(target_os = "linux")]
fn pulse_input_available() -> bool {
    static AVAILABLE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        let Ok(ffmpeg) = get_ffmpeg_path() else {
            return false;
        };
        Command::new(&ffmpeg)
            .args(["-hide_banner", "-devices"])
            .output()
            .map(|output| lists_input_device(&String::from_utf8_lossy(&output.stdout), "pulse"))
            .unwrap_or(false)
    })
}

/// Whether `ffmpeg -devices` output lists `name` as an input (demuxing) device.
/// Lines look like ` D  pulse           Pulse audio input`; the first column's
/// `D` is the input flag.
#[cfg(any(target_os = "linux", test))]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(super) fn lists_input_device(devices_output: &str, name: &str) -> bool {
    devices_output.lines().any(|line| {
        let mut fields = line.split_whitespace();
        matches!(
            (fields.next(), fields.next()),
            (Some(flags), Some(device)) if flags.contains('D') && device == name
        )
    })
}

/// What a DirectShow device offers, as `-list_devices` reports it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(super) enum DshowKind {
    Video,
    Audio,
    Both,
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
impl DshowKind {
    pub(super) fn has_video(self) -> bool {
        matches!(self, Self::Video | Self::Both)
    }

    pub(super) fn has_audio(self) -> bool {
        matches!(self, Self::Audio | Self::Both)
    }
}

/// Parse `ffmpeg -f dshow -list_devices true -i dummy` output.
///
/// Two formats exist. FFmpeg 4 printed section headers — `DirectShow video
/// devices`, `DirectShow audio devices` — with bare quoted names beneath.
/// FFmpeg 5 dropped the headers and suffixes each name with its type:
/// `"Integrated Camera" (video)`, `"Microphone" (audio)`, `(none)` for a
/// device it cannot use. Parsing only the headers found no devices at all on
/// the FFmpeg we ship, so both are understood: a suffix decides, and a bare
/// name takes its section's type. `Alternative name` lines (the device's
/// moniker) are not devices.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(super) fn parse_dshow_devices(stderr: &str) -> Vec<(String, DshowKind)> {
    let mut section: Option<DshowKind> = None;
    let mut devices = Vec::new();
    for line in stderr.lines() {
        if line.contains("DirectShow video devices") {
            section = Some(DshowKind::Video);
            continue;
        }
        if line.contains("DirectShow audio devices") {
            section = Some(DshowKind::Audio);
            continue;
        }
        if line.contains("Alternative name") {
            continue;
        }
        let Some(open) = line.find('"') else {
            continue;
        };
        let Some(len) = line[open + 1..].find('"') else {
            continue;
        };
        let name = &line[open + 1..open + 1 + len];
        if name.is_empty() {
            continue;
        }
        let suffix = line[open + 2 + len..].trim();
        let kind = match suffix {
            "(video)" => Some(DshowKind::Video),
            "(audio)" => Some(DshowKind::Audio),
            "(audio, video)" | "(video, audio)" => Some(DshowKind::Both),
            "(none)" => None,
            "" => section,
            _ => None,
        };
        if let Some(kind) = kind {
            devices.push((name.to_string(), kind));
        }
    }
    devices
}

/// Find the first available DirectShow audio device on Windows, used to
/// auto-attach the system microphone to a video-only capture. Returns
/// `None` when discovery fails or no audio devices are present — the
/// caller falls back to video-only recording in that case.
#[cfg(target_os = "windows")]
fn find_default_dshow_audio_device() -> Option<String> {
    let ffmpeg = get_ffmpeg_path().ok()?;
    let mut command = Command::new(&ffmpeg);
    command.args([
        "-hide_banner",
        "-f",
        "dshow",
        "-list_devices",
        "true",
        "-i",
        "dummy",
    ]);
    crate::utils::process::hide_console(&mut command);
    let output = command.output().ok()?;
    let name = parse_dshow_devices(&String::from_utf8_lossy(&output.stderr))
        .into_iter()
        .find(|(_, kind)| kind.has_audio())
        .map(|(name, _)| name)?;
    log::info!("Auto-selected dshow audio device: {name}");
    Some(name)
}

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

/// Escape a path for the *filename* position of an FFmpeg `tee` slot.
///
/// The tee spec is a single argument holding a small language —
/// `[opts]path|[opts]path` — so the capture destination is interpolated into
/// syntax rather than passed as an argument of its own. FFmpeg reads each
/// slot with `av_get_token`, which treats `|` as the slot separator, `\` as
/// an escape and `'` as a quote. All three are legal in a macOS/Linux
/// filename and arrive here straight from the user's save dialog.
///
/// Measured against the system FFmpeg, asking for `<dir>/a|b.mp4`:
///
///   - unescaped → *two* outputs: `<dir>/a`, plus a second file `b.mp4`
///     written relative to the process CWD. That is the injection — the leaf
///     of the requested path decides where an extra file lands.
///   - escaped → one output, `<dir>/a|b.mp4`, as asked.
///
/// A lone `'` is the same defect wearing a usability hat: the quote it opens
/// swallows the `|` that follows, so `O'Brien match.mp4` collapses the MP4
/// and HLS slots into one nonexistent destination and the capture writes
/// nothing at all. Measured the same way — no files, no error the user sees.
///
/// Escaping rather than rejecting, because each of these is a name a user may
/// legitimately type. `[` and `]` need no handling: tee reads an option block
/// only at the *start* of a slot, and this path always follows `[f=mp4]`.
pub(super) fn escape_tee_path(path: &str) -> String {
    // Native separators first. FFmpeg accepts `/` on Windows, and this is the
    // normalization the pipeline has always shipped; escaping them as `\\`
    // would work too, but there is no Windows host in the test loop to
    // re-prove that on. On Unix a `\` is an ordinary filename byte, so it
    // falls through to the escape below instead of becoming a separator.
    #[cfg(windows)]
    let path = &path.replace('\\', "/");

    let mut escaped = String::with_capacity(path.len());
    for ch in path.chars() {
        if matches!(ch, '\\' | '\'' | '|') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped
}

/// Build FFmpeg's input arguments for a network source.
///
/// Network sources jitter: RTSP servers reorder packets, RTMP origins
/// drop frames, public HLS playlists go through CDNs that occasionally
/// 5xx. Without resilience flags, any of those will crash FFmpeg's
/// demuxer and surface as a `live-capture-interrupted` event — which
/// triggers a reconnect onto a new recording segment and resets the HLS
/// playlist. The flags below absorb those transient errors in-process so
/// the recording keeps growing rather than restarting.
///
/// `headers` is the set the resolver decided this input may carry — see
/// `ResolvedNetworkSource::ffmpeg_headers`. It is deliberately not the raw
/// Web Player harvest: this function has no way to know which hosts the input
/// will end up reaching, so the decision is made before the call.
pub(super) fn build_network_input_args(
    url: &str,
    headers: &std::collections::HashMap<String, String>,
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

    // By parsed scheme, not by prefix: `RTSP://` and `rtsps://` are RTSP too,
    // and a prefix check sent both down the HTTP branch.
    let is_rtsp = url::Url::parse(url)
        .map(|parsed| matches!(parsed.scheme(), "rtsp" | "rtsps"))
        .unwrap_or(false);

    if is_rtsp {
        // RTSP has no input-side reconnect in FFmpeg (the demuxer doesn't
        // expose one), so we lean on TCP retransmission + a socket timeout
        // and let discardcorrupt mop up jitter from kernel reordering.
        args.extend([
            "-rtsp_transport".to_string(),
            "tcp".to_string(),
            // Socket I/O timeout in microseconds. This is `-timeout`, not
            // `-stimeout`: FFmpeg 5 removed `stimeout`, and every supported
            // FFmpeg rejected the whole command line on it — no RTSP source
            // could be opened at all.
            "-timeout".to_string(),
            TIMEOUT_US.to_string(),
            "-i".to_string(),
            url.to_string(),
        ]);
    } else {
        // HTTP / HLS / RTMP — these all share the avio reconnect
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
        let mut user_agent: Option<&String> = None;
        let mut referer: Option<&String> = None;
        let mut extra: Vec<(&String, &String)> = Vec::new();
        for (k, v) in headers {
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

        args.extend(["-i".to_string(), url.to_string()]);
    }

    args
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
/// pairs once each one-second segment is flushed. If we hand hls.js an empty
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
