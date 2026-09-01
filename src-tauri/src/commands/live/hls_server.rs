//! HLS-over-HTTP server for the live-capture preview pipeline.
//!
//! Spawns a TCP listener on a free port and serves the m3u8 playlist +
//! .ts segments FFmpeg writes to a tempdir.  Token-gated (the FE reads
//! the URL from `start_live_capture`'s response), CORS-open, supports
//! Range requests for segment streaming.
//!
//! Self-contained: nothing outside this module needs the request
//! handlers; only `start_hls_server` is `pub(super)` so the capture
//! flow can wire it into the preview URL.

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct ProxyParams {
    pub remote_url: String,
    pub headers: HashMap<String, String>,
    pub port: u16,
    pub token: String,
}

use super::STREAM_CHUNK_BYTES;

const HLS_CORS_HEADERS: &str = concat!(
    "Access-Control-Allow-Origin: *\r\n",
    "Access-Control-Allow-Methods: GET, OPTIONS\r\n",
    "Access-Control-Allow-Headers: Range\r\n",
    "Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n",
    // We serve one response per connection then close the socket. FFmpeg's HLS
    // demuxer keeps connections alive by default (`http_persistent`) and would
    // reuse the socket for its next request, getting "Connection reset by peer"
    // when our handler thread has already dropped the stream. Tell the client
    // not to reuse the connection so it reconnects cleanly each request.
    "Connection: close\r\n",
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

/// Write a non-cacheable HLS playlist response with the common CORS contract.
fn write_playlist(stream: &mut TcpStream, body: &str) {
    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/vnd.apple.mpegurl\r\nContent-Length: {}\r\n{HLS_CORS_HEADERS}Cache-Control: no-cache, no-store\r\n\r\n",
        body.len()
    );
    if stream.write_all(header.as_bytes()).is_ok() {
        let _ = stream.write_all(body.as_bytes());
    }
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
pub(super) fn start_hls_server(
    port: u16,
    hls_dir: PathBuf,
    shutdown: Arc<Mutex<bool>>,
    token: Arc<Mutex<Option<String>>>,
    proxy_params: Arc<Mutex<Option<ProxyParams>>>,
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
                    let proxy = Arc::clone(&proxy_params);
                    thread::spawn(move || handle_hls_request(stream, dir, token, proxy));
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

fn handle_hls_request(
    mut stream: TcpStream,
    dir: PathBuf,
    token: Arc<Mutex<Option<String>>>,
    proxy_params: Arc<Mutex<Option<ProxyParams>>>,
) {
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
                "Connection: close\r\n",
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

    // Token auth. The token is mandatory: the capture and preview flows both
    // publish one before `start_hls_server` is called, so "no token set" only
    // happens between a teardown clearing it and the accept loop noticing the
    // shutdown flag. Serving unauthenticated during that window is a strictly
    // worse answer than refusing, so an absent token rejects everything.
    {
        let expected = token.lock().ok().and_then(|g| g.clone());
        let supplied = extract_token(raw_path).unwrap_or("");
        match expected {
            Some(expected) if supplied == expected => {}
            _ => {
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

    if path_clean == "proxy_playlist.m3u8" {
        serve_proxy_playlist(&mut stream, raw_path, &proxy_params);
        return;
    }

    // Confine the request to the serving directory. `dir.join(p)` followed by
    // `starts_with(&dir)` — what this used to do — is not a guard at all:
    // `Path::starts_with` compares components lexically and never resolves
    // `..`, so every traversal passed it. `resolve_within` canonicalizes both
    // sides before comparing, which also stops a symlink planted in the HLS
    // tempdir from pointing out of it.
    let file_path = match crate::utils::path::resolve_within(&dir, path_clean) {
        Ok(path) => path,
        Err(crate::error::AppError::FileNotFound(_)) => {
            write_error(&mut stream, "HTTP/1.1 404 Not Found", "Not Found");
            return;
        }
        Err(_) => {
            write_error(&mut stream, "HTTP/1.1 403 Forbidden", "Forbidden");
            return;
        }
    };

    let extension = file_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|ext| ext.to_lowercase());

    let content_type = match extension.as_deref() {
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
    write_playlist(stream, &body);
}

/// Separate a playlist line's content from its original LF or CRLF ending.
fn split_line_ending(line: &str) -> (&str, &str) {
    line.find(['\n', '\r'])
        .map_or((line, ""), |index| (&line[..index], &line[index..]))
}

/// Append `?token=<tok>` (or `&token=<tok>`) to every non-comment, non-blank
/// line in an HLS playlist. Comments (`#...`) and blank lines are passed
/// through untouched. Preserves the original line endings.
pub(super) fn rewrite_playlist_with_token(playlist: &str, token: &str) -> String {
    let mut out = String::with_capacity(playlist.len() + playlist.len() / 8);
    for line in playlist.split_inclusive('\n') {
        // Separate the textual content from the trailing line terminator
        // so our injection never lands between CR/LF bytes.
        let (body, terminator) = split_line_ending(line);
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

fn serve_proxy_playlist(
    stream: &mut TcpStream,
    raw_path: &str,
    proxy_params: &Arc<Mutex<Option<ProxyParams>>>,
) {
    let params = match proxy_params.lock().ok().and_then(|g| g.clone()) {
        Some(p) => p,
        None => {
            write_error(stream, "HTTP/1.1 404 Not Found", "Proxy parameters not set");
            return;
        }
    };

    // 1. Extract and decode the target remote URL from query params
    let remote_url = match extract_query_param(raw_path, "remote_url") {
        Some(u) => match percent_encoding::percent_decode_str(&u).decode_utf8() {
            Ok(decoded) => decoded.into_owned(),
            Err(_) => {
                write_error(
                    stream,
                    "HTTP/1.1 400 Bad Request",
                    "Invalid remote_url encoding",
                );
                return;
            }
        },
        None => params.remote_url.clone(),
    };

    let client = match reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            write_error(
                stream,
                "HTTP/1.1 500 Internal Server Error",
                &format!("Failed to build HTTP client: {e}"),
            );
            return;
        }
    };

    let mut req = client.get(&remote_url);
    for (k, v) in &params.headers {
        req = req.header(k, v);
    }

    let response = match req.send() {
        Ok(r) => r,
        Err(e) => {
            write_error(
                stream,
                "HTTP/1.1 502 Bad Gateway",
                &format!("Failed to fetch remote playlist: {e}"),
            );
            return;
        }
    };

    if !response.status().is_success() {
        let status = response.status();
        write_error(
            stream,
            &format!("HTTP/1.1 {status}"),
            &format!("Remote playlist request failed with status: {status}"),
        );
        return;
    }

    let text = match response.text() {
        Ok(t) => t,
        Err(e) => {
            write_error(
                stream,
                "HTTP/1.1 500 Internal Server Error",
                &format!("Failed to read remote playlist body: {e}"),
            );
            return;
        }
    };

    let body = rewrite_playlist_to_absolute(&text, &remote_url, params.port, &params.token);
    write_playlist(stream, &body);
}

fn extract_query_param(raw_path: &str, param_name: &str) -> Option<String> {
    let query = raw_path.split('?').nth(1)?;
    for kv in query.split('&') {
        let mut parts = kv.splitn(2, '=');
        let k = parts.next()?;
        if k == param_name {
            return parts.next().map(|v| v.to_string());
        }
    }
    None
}

pub(super) fn rewrite_playlist_to_absolute(
    playlist: &str,
    base_url_str: &str,
    local_port: u16,
    local_token: &str,
) -> String {
    let base_url = match url::Url::parse(base_url_str) {
        Ok(u) => u,
        Err(_) => return playlist.to_string(),
    };

    let mut out = String::with_capacity(playlist.len() + playlist.len() / 4);
    for line in playlist.split_inclusive('\n') {
        let (body, terminator) = split_line_ending(line);
        let trimmed = body.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            out.push_str(line);
        } else {
            // Resolve relative path against base_url
            let abs_url_str = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
                trimmed.to_string()
            } else {
                match base_url.join(trimmed) {
                    Ok(abs_url) => abs_url.as_str().to_string(),
                    Err(_) => trimmed.to_string(),
                }
            };

            // If it is another playlist (.m3u8), route it through our proxy too!
            // Exclude segments containing /file/seg.ts or .ts since YouTube segment paths include index.m3u8.
            let is_playlist_file = (abs_url_str.contains(".m3u8")
                || abs_url_str.contains("manifest/hls"))
                && !abs_url_str.contains("/file/seg.ts")
                && !abs_url_str.contains(".ts");

            if is_playlist_file {
                let encoded_remote = percent_encoding::utf8_percent_encode(
                    &abs_url_str,
                    percent_encoding::NON_ALPHANUMERIC,
                )
                .to_string();
                let proxy_url = format!(
                    "http://127.0.0.1:{local_port}/proxy_playlist.m3u8?token={local_token}&remote_url={encoded_remote}"
                );
                out.push_str(&proxy_url);
                out.push_str(terminator);
            } else {
                // Segment URL: pass through verbatim. YouTube's media playlists list
                // segment paths with `%3D`-encoded sub-delimiters and the CDN expects
                // them exactly as given — re-encoding or decoding them changes the URL
                // and breaks the request.
                out.push_str(&abs_url_str);
                out.push_str(terminator);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_extract_token_parses_query() {
        assert_eq!(extract_token("/live.m3u8?token=abc"), Some("abc"));
        assert_eq!(extract_token("/live.m3u8?x=1&token=abc"), Some("abc"));
        assert_eq!(extract_token("/live.m3u8"), None);
    }

    #[test]
    fn rewrite_playlist_appends_token_to_segments() {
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
        assert!(rewritten.contains("#EXTM3U\n"));
        assert!(rewritten.contains("#EXTINF:2.000000,\n"));
    }

    #[test]
    fn rewrite_playlist_preserves_line_endings_and_existing_queries() {
        let crlf = rewrite_playlist_with_token("#EXTM3U\r\nseg00000.ts\r\n", "xyz");
        assert!(crlf.contains("seg00000.ts?token=xyz\r\n"));

        let query = rewrite_playlist_with_token("#EXTM3U\nseg00000.ts?foo=1\n", "tok");
        assert!(query.contains("seg00000.ts?foo=1&token=tok"));
    }

    #[test]
    fn test_rewrite_playlist_to_absolute() {
        let base_url = "https://rr1---sn-h0jeln7l.googlevideo.com/videoplayback/id/123/playlist/index.m3u8?lsparams=abc";
        let playlist = "#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5.000,\nindex.m3u8/sq/722/goap/lmt=1/file/seg.ts\n#EXTINF:5.000,\nvariant.m3u8\n#EXTINF:5.000,\nhttps://absolute.com/seg.ts";
        let rewritten = rewrite_playlist_to_absolute(playlist, base_url, 8080, "abc");

        let lines: Vec<&str> = rewritten.lines().collect();
        assert_eq!(lines[0], "#EXTM3U");
        // segment ending in /file/seg.ts should NOT be proxied, but resolved to absolute
        assert_eq!(lines[3], "https://rr1---sn-h0jeln7l.googlevideo.com/videoplayback/id/123/playlist/index.m3u8/sq/722/goap/lmt=1/file/seg.ts");
        // variant.m3u8 should be proxied
        assert_eq!(lines[5], "http://127.0.0.1:8080/proxy_playlist.m3u8?token=abc&remote_url=https%3A%2F%2Frr1%2D%2D%2Dsn%2Dh0jeln7l%2Egooglevideo%2Ecom%2Fvideoplayback%2Fid%2F123%2Fplaylist%2Fvariant%2Em3u8");
        assert_eq!(lines[7], "https://absolute.com/seg.ts");
    }

    #[test]
    fn test_rewrite_playlist_to_absolute_preserves_variant_encodings() {
        let base_url = "https://manifest.googlevideo.com/api/manifest/hls_playlist/sgoap/gir%3Dyes%3Bitag%3D140/playlist/index.m3u8";
        let playlist = "#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5.000,\nindex.m3u8/sq/722/goap/lmt%3D1/file/seg.ts\n#EXTINF:5.000,\nsub_variant.m3u8";
        let rewritten = rewrite_playlist_to_absolute(playlist, base_url, 8080, "abc");
        let lines: Vec<&str> = rewritten.lines().collect();
        // Segment url resolves to absolute and is passed through verbatim — the
        // `%3D` sub-delimiters (both inherited from base_url and in the segment's
        // own path) are preserved exactly as YouTube's CDN expects them.
        assert_eq!(
            lines[3],
            "https://manifest.googlevideo.com/api/manifest/hls_playlist/sgoap/gir%3Dyes%3Bitag%3D140/playlist/index.m3u8/sq/722/goap/lmt%3D1/file/seg.ts"
        );
        // Sub-variant playlist is still proxied (routed back through our server).
        assert_eq!(
            lines[5],
            "http://127.0.0.1:8080/proxy_playlist.m3u8?token=abc&remote_url=https%3A%2F%2Fmanifest%2Egooglevideo%2Ecom%2Fapi%2Fmanifest%2Fhls%5Fplaylist%2Fsgoap%2Fgir%253Dyes%253Bitag%253D140%2Fplaylist%2Fsub%5Fvariant%2Em3u8"
        );
    }

    // ── Request-path confinement (end to end over a real socket) ────────
    //
    // These drive `start_hls_server` itself rather than a helper, because the
    // bug being pinned lived in the request handler: it joined the client path
    // onto the serving directory and then "checked" it with
    // `Path::starts_with`, which is lexical and never resolves `..`. Every
    // traversal passed. See `utils::path::resolve_within`.

    use std::net::TcpStream;

    /// Send one raw request line and return the whole response, or `None` when
    /// nothing is listening yet (the readiness probe polls through this).
    fn try_request(port: u16, raw_path: &str) -> Option<String> {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).ok()?;
        stream
            .write_all(format!("GET {raw_path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes())
            .ok()?;
        stream.flush().ok()?;
        let mut response = Vec::new();
        // The handler always closes after responding, so read to EOF.
        let _ = stream.read_to_end(&mut response);
        Some(String::from_utf8_lossy(&response).into_owned())
    }

    /// Same, for assertions — by then the server is known to be up.
    fn request(port: u16, raw_path: &str) -> String {
        try_request(port, raw_path).expect("test server should be listening")
    }

    /// The response's status line.
    fn request_status(port: u16, raw_path: &str) -> String {
        request(port, raw_path)
            .lines()
            .next()
            .unwrap_or("")
            .trim()
            .to_string()
    }

    struct TestServer {
        port: u16,
        dir: tempfile::TempDir,
        shutdown: Arc<Mutex<bool>>,
    }

    impl Drop for TestServer {
        fn drop(&mut self) {
            if let Ok(mut flag) = self.shutdown.lock() {
                *flag = true;
            }
        }
    }

    /// Start a server on a free port and hand back a handle that shuts it down
    /// on drop.
    ///
    /// `start_hls_server` takes a port number rather than a bound listener, so
    /// the port has to be probed and released before it can be handed over —
    /// and under `cargo test`'s parallelism another test can take it in that
    /// gap, leaving our server unbound and our requests answered by whoever
    /// won. Rather than assert against a stranger's responses, each attempt
    /// writes a marker unique to this server and only accepts the port once a
    /// probe reads that marker back. (The same probe-then-release race exists
    /// in `find_available_port`; here it only costs a retry.)
    fn spawn_test_server(token: Option<&str>) -> TestServer {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(dir.path().join("seg00001.ts"), b"segment-bytes").expect("write segment");
        // The tempdir name is unique per server, so a probe that reads this
        // back proves we are talking to our own listener and not to another
        // test's server that won the port.
        let marker = format!(
            "probe-{}",
            dir.path().file_name().unwrap_or_default().to_string_lossy()
        );
        std::fs::write(dir.path().join("probe.ts"), marker.as_bytes()).expect("write probe");

        let shutdown = Arc::new(Mutex::new(false));
        let probe_token = token.unwrap_or_default().to_string();

        for _ in 0..20 {
            let listener = TcpListener::bind("127.0.0.1:0").expect("probe port");
            let port = listener.local_addr().expect("addr").port();
            drop(listener);

            start_hls_server(
                port,
                dir.path().to_path_buf(),
                Arc::clone(&shutdown),
                Arc::new(Mutex::new(token.map(str::to_string))),
                Arc::new(Mutex::new(None)),
            );

            // The listener binds on a spawned thread. Confirm the server that
            // answers on this port is ours by reading back our own marker —
            // for the no-token case a 401 is the only proof available, since
            // that server refuses to serve anything.
            for _ in 0..100 {
                let Some(response) = try_request(port, &format!("/probe.ts?token={probe_token}"))
                else {
                    // Nothing listening yet — the bind happens on a spawned
                    // thread. Keep polling this port.
                    thread::sleep(Duration::from_millis(10));
                    continue;
                };
                let ours = if token.is_some() {
                    response.contains(&marker)
                } else {
                    response.starts_with("HTTP/1.1 401")
                };
                if ours {
                    return TestServer {
                        port,
                        dir,
                        shutdown,
                    };
                }
                if !response.is_empty() {
                    // Someone else won this port; take a new one.
                    break;
                }
                thread::sleep(Duration::from_millis(10));
            }
        }

        panic!("could not obtain a port for the test HLS server");
    }

    #[test]
    fn serves_a_segment_inside_the_serving_directory() {
        let server = spawn_test_server(Some("t0ken"));
        let response = request(server.port, "/seg00001.ts?token=t0ken");
        assert!(
            response.starts_with("HTTP/1.1 200 OK"),
            "a normal segment request must still be served, got: {:?}",
            response.lines().next()
        );
        assert!(
            response.ends_with("segment-bytes"),
            "the served body must be the file inside the serving directory"
        );
    }

    #[test]
    fn rejects_a_traversal_out_of_the_serving_directory() {
        let server = spawn_test_server(Some("t0ken"));
        let outside = server
            .dir
            .path()
            .parent()
            .unwrap()
            .join("hls_escape_probe.txt");
        std::fs::write(&outside, b"must-not-be-served").expect("write probe");

        let status = request_status(server.port, "/../hls_escape_probe.txt?token=t0ken");
        let _ = std::fs::remove_file(&outside);

        assert_eq!(
            status, "HTTP/1.1 403 Forbidden",
            "`dir.join(\"..\")` still `starts_with(dir)`, so a lexical guard would serve this"
        );
    }

    #[test]
    fn rejects_a_deep_traversal_to_a_system_file() {
        let server = spawn_test_server(Some("t0ken"));
        assert_eq!(
            request_status(server.port, "/../../../../../../etc/passwd?token=t0ken"),
            "HTTP/1.1 403 Forbidden"
        );
    }

    #[test]
    fn rejects_a_traversing_playlist_request() {
        // `.m3u8` takes a different branch (read_to_string + rewrite), so it
        // needs its own coverage.
        let server = spawn_test_server(Some("t0ken"));
        assert_eq!(
            request_status(
                server.port,
                "/../../../../../../etc/passwd.m3u8?token=t0ken"
            ),
            "HTTP/1.1 403 Forbidden"
        );
    }

    #[test]
    fn rejects_a_missing_segment_as_not_found() {
        let server = spawn_test_server(Some("t0ken"));
        assert_eq!(
            request_status(server.port, "/seg99999.ts?token=t0ken"),
            "HTTP/1.1 404 Not Found",
            "a path inside the root that does not exist must not read as Forbidden"
        );
    }

    #[test]
    fn rejects_a_wrong_token() {
        let server = spawn_test_server(Some("t0ken"));
        assert_eq!(
            request_status(server.port, "/seg00001.ts?token=wrong"),
            "HTTP/1.1 401 Unauthorized"
        );
    }

    #[test]
    fn rejects_every_request_when_no_token_is_set() {
        // Teardown clears the token a few statements before it raises the
        // shutdown flag; that window must refuse rather than serve openly.
        let server = spawn_test_server(None);
        assert_eq!(
            request_status(server.port, "/seg00001.ts"),
            "HTTP/1.1 401 Unauthorized"
        );
    }
}
