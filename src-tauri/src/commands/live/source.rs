//! Network-source classification and YouTube stream resolution.
//!
//! This module has no capture-manager state. It converts an input URL into
//! source metadata or a fetchable YouTube manifest before the process
//! lifecycle module constructs FFmpeg commands.

use std::process::Command;

use crate::commands::video::get_ytdlp_path;
use crate::error::{AppError, AppResult};

/// Validate that `url` is parseable and uses a streaming-protocol scheme we
/// actually want to hand to FFmpeg — the one allowlist for every way a network
/// URL reaches it: the capture, the preview and the Web Player.
///
/// This is the critical trust boundary for the Web Player flow: the helper
/// browser loads an arbitrary external page, and *any* script on that page
/// can invoke `report_detected_stream` via the Tauri IPC bridge. Without
/// this allowlist a hostile page (or a compromised legitimate one) could
/// hand us `file:///etc/passwd`, `concat:`, `gopher://10.0.0.1:25/...`, or
/// any other URI that FFmpeg's avio layer happens to understand — turning
/// a screen-capture utility into an SSRF / local-file-read primitive. The
/// capture command checks it again because it is an IPC entry point of its
/// own.
///
/// The allowlist is exactly the schemes `build_network_input_args` knows how
/// to set up and the bundled FFmpeg can open: `http`/`https` through the avio
/// HTTP demuxer (HLS, DASH, MJPEG); `rtsp(s)` through the RTSP branch;
/// `rtmp(s)` through the avio reconnect machinery. `srt` used to be listed,
/// but the bundled FFmpeg is built without libsrt and answers every `srt://`
/// URL with "Protocol not found". Adding a scheme here means teaching
/// `build_network_input_args` — and the FFmpeg build — first.
pub(crate) fn validate_stream_url(url: &str) -> AppResult<()> {
    let parsed: url::Url = url
        .trim()
        .parse()
        .map_err(|e| AppError::Validation(format!("invalid stream URL: {e}")))?;
    if !matches!(
        parsed.scheme(),
        "http" | "https" | "rtsp" | "rtsps" | "rtmp" | "rtmps"
    ) {
        return Err(AppError::Validation(format!(
            "rejected stream scheme '{}': only http/https/rtsp/rtmp are allowed",
            parsed.scheme()
        )));
    }
    Ok(())
}

pub(super) fn is_hls_playlist_url(url_str: &str) -> bool {
    if let Ok(parsed) = url::Url::parse(url_str) {
        if parsed.scheme() == "http" || parsed.scheme() == "https" {
            let path = parsed.path().to_ascii_lowercase();
            return path.contains(".m3u8") || path.contains("manifest/hls");
        }
    }
    false
}

/// True when a network stream belongs to YouTube, including the Google Video
/// CDN hosts used for manifests and segments.
pub(super) fn is_youtube_stream(url_str: &str) -> bool {
    url::Url::parse(url_str)
        .ok()
        .and_then(|url| url.host_str().map(str::to_ascii_lowercase))
        .is_some_and(|host| {
            host == "googlevideo.com"
                || host.ends_with(".googlevideo.com")
                || host == "youtube.com"
                || host.ends_with(".youtube.com")
                || host == "youtu.be"
        })
}

/// Extract the video id from a Google Video path, a source query, or the
/// originating YouTube referer, in that order.
fn youtube_video_id(url_str: &str, referer: Option<&str>) -> Option<String> {
    let parsed = url::Url::parse(url_str).ok()?;

    if let Some(segments) = parsed.path_segments() {
        let segments: Vec<&str> = segments.collect();
        if let Some(position) = segments.iter().position(|segment| *segment == "id") {
            if let Some(id_segment) = segments.get(position + 1) {
                let id = id_segment.split('.').next().unwrap_or(id_segment);
                if !id.is_empty() {
                    return Some(id.to_string());
                }
            }
        }
    }

    if let Some((_, value)) = parsed.query_pairs().find(|(key, _)| key == "v") {
        return Some(value.into_owned());
    }

    referer
        .and_then(|value| url::Url::parse(value).ok())
        .and_then(|url| {
            url.query_pairs()
                .find(|(key, _)| key == "v")
                .map(|(_, value)| value.into_owned())
        })
}

/// Resolve a fetchable HLS manifest for a YouTube live stream. yt-dlp owns the
/// player handshake; the capture lifecycle only receives the resolved URL.
pub(super) fn resolve_youtube_url(source_url: &str, referer: Option<&str>) -> AppResult<String> {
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
        .map_err(|error| AppError::Internal(format!("Failed to run yt-dlp: {error}")))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let lines: Vec<&str> = stderr
            .lines()
            .filter(|line| !line.trim().is_empty())
            .collect();
        let tail = lines[lines.len().saturating_sub(4)..].join("; ");
        return Err(AppError::Internal(format!(
            "yt-dlp could not resolve the YouTube stream: {tail}"
        )));
    }

    String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .find(|line| line.starts_with("http"))
        .map(str::to_string)
        .ok_or_else(|| AppError::Internal("yt-dlp returned no stream URL".to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifies_youtube_and_google_video_hosts() {
        assert!(is_youtube_stream(
            "https://manifest.googlevideo.com/api/manifest/hls_playlist/id/abc.2/playlist/index.m3u8"
        ));
        assert!(is_youtube_stream(
            "https://rr1---sn.example.googlevideo.com/videoplayback/id/abc.2/file/seg.ts"
        ));
        assert!(is_youtube_stream("https://www.youtube.com/watch?v=abc"));
        assert!(is_youtube_stream("https://youtu.be/abc"));
        assert!(!is_youtube_stream(
            "https://googlevideo.com.evil.example/live.m3u8"
        ));
        assert!(!is_youtube_stream(
            "https://notyoutube.com.evil.example/live.m3u8"
        ));
    }

    #[test]
    fn extracts_google_video_id_before_query_or_referer() {
        let url = "https://manifest.googlevideo.com/api/manifest/hls_playlist/id/ogFlhfQD2KE.2/playlist/index.m3u8?v=query";
        assert_eq!(youtube_video_id(url, None).as_deref(), Some("ogFlhfQD2KE"));
    }

    #[test]
    fn extracts_id_from_source_or_referer_query() {
        assert_eq!(
            youtube_video_id("https://www.youtube.com/watch?v=source", None).as_deref(),
            Some("source")
        );
        assert_eq!(
            youtube_video_id(
                "https://example.com/live.m3u8",
                Some("https://m.youtube.com/watch?v=referer")
            )
            .as_deref(),
            Some("referer")
        );
    }

    #[test]
    fn classifies_only_http_hls_urls() {
        assert!(is_hls_playlist_url("https://example.com/live.M3U8"));
        assert!(is_hls_playlist_url("https://example.com/api/manifest/hls"));
        assert!(!is_hls_playlist_url("rtsp://example.com/live.m3u8"));
    }
}
