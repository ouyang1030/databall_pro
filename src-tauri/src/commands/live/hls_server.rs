//! HLS-over-HTTP server for the live-capture preview pipeline.
//!
//! Serves the m3u8 playlist + `.ts` segments FFmpeg writes to a tempdir, and
//! proxies a remote playlist for network sources. Token-gated (the FE reads
//! the URL from `start_live_capture`'s response), CORS-open, Range-capable.
//!
//! Request parsing, the token check, content types, Range replies and the
//! accept loop live in `crate::http`, shared with the media server in
//! `commands::video` — see that module for why. What stays here is what is
//! actually specific to HLS: confinement to the serving directory, the
//! playlist token rewrite, and the remote-playlist proxy.
//!
//! Self-contained: nothing outside this module needs the request handlers;
//! only `start_hls_server` is `pub(super)` so the capture flow can wire it
//! into the preview URL.

use crate::http::{self, Request};
use std::collections::HashMap;
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct ProxyParams {
    pub remote_url: String,
    pub headers: HashMap<String, String>,
    pub port: u16,
    pub token: String,
}

/// Extensions this server answers for; anything else falls back to bytes.
const HLS_CONTENT_TYPES: &[(&str, &str)] = &[
    ("m3u8", "application/vnd.apple.mpegurl"),
    ("ts", "video/mp2t"),
    ("m4s", "video/mp4"),
    ("mp4", "video/mp4"),
];

/// Segments are immutable once written, so they cache forever; playlists are
/// rewritten on every poll and must not be cached at all.
const SEGMENT_CACHE: &str = "Cache-Control: public, max-age=31536000\r\n";
const PLAYLIST_CACHE: &str = "Cache-Control: no-cache, no-store\r\n";

/// Start the HLS file server on `port`.
///
/// Serves `.m3u8` playlists (rewritten so every segment URI carries the
/// token), `.ts` / `.m4s` segments with Range support, and the remote-playlist
/// proxy for network sources. Stops when `shutdown` is raised.
pub(super) fn start_hls_server(
    port: u16,
    hls_dir: PathBuf,
    shutdown: Arc<Mutex<bool>>,
    token: Arc<Mutex<Option<String>>>,
    proxy_params: Arc<Mutex<Option<ProxyParams>>>,
) {
    let listener = match TcpListener::bind(format!("127.0.0.1:{port}")) {
        Ok(listener) => listener,
        Err(error) => {
            log::error!("HLS server failed to bind on port {port}: {error}");
            return;
        }
    };
    log::info!(
        "HLS file server on 127.0.0.1:{port}, serving {}",
        hls_dir.display()
    );
    http::serve(
        "HLS server",
        listener,
        Some(shutdown),
        move |request, stream| {
            handle_hls_request(
                request,
                stream,
                hls_dir.clone(),
                Arc::clone(&token),
                Arc::clone(&proxy_params),
            )
        },
    );
}

fn handle_hls_request(
    request: Request,
    mut stream: TcpStream,
    dir: PathBuf,
    token: Arc<Mutex<Option<String>>>,
    proxy_params: Arc<Mutex<Option<ProxyParams>>>,
) {
    if request.is_preflight() {
        http::write_preflight(&mut stream);
        return;
    }

    let expected = token.lock().ok().and_then(|guard| guard.clone());
    if !request.token_matches(expected.as_deref()) {
        http::write_error(&mut stream, "HTTP/1.1 401 Unauthorized", "Unauthorized");
        return;
    }

    let path_clean = request.path();

    if path_clean == "proxy_playlist.m3u8" {
        serve_proxy_playlist(&mut stream, &request, &proxy_params);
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
        Err(error) => {
            http::write_path_error(&mut stream, &error);
            return;
        }
    };

    // Playlists need a rewrite so every segment URI carries the ?token=...
    // that the WebView won't forward automatically from the manifest request
    // (HTTP relative URLs don't inherit a parent URL's query string).
    if path_clean.ends_with(".m3u8") {
        serve_playlist(&mut stream, &file_path, &token);
        return;
    }

    http::serve_file(
        &mut stream,
        &request,
        &file_path,
        http::content_type_for(&file_path, HLS_CONTENT_TYPES, "application/octet-stream"),
        SEGMENT_CACHE,
    );
}

/// Serve an HLS playlist, rewriting each segment URI so it carries the same
/// `?token=...` the manifest was fetched with. Without this rewrite, hls.js
/// would request `/seg00000.ts` without the token and the server would 401.
fn serve_playlist(stream: &mut TcpStream, file_path: &Path, token: &Arc<Mutex<Option<String>>>) {
    let text = match std::fs::read_to_string(file_path) {
        Ok(text) => text,
        Err(_) => {
            http::write_error(stream, "HTTP/1.1 404 Not Found", "Not Found");
            return;
        }
    };

    let body = match token.lock().ok().and_then(|guard| guard.clone()) {
        Some(token) => rewrite_playlist_with_token(&text, &token),
        None => text,
    };
    http::write_body(
        stream,
        "application/vnd.apple.mpegurl",
        PLAYLIST_CACHE,
        &body,
    );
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

fn serve_proxy_playlist(
    stream: &mut TcpStream,
    request: &Request,
    proxy_params: &Arc<Mutex<Option<ProxyParams>>>,
) {
    let params = match proxy_params.lock().ok().and_then(|g| g.clone()) {
        Some(p) => p,
        None => {
            http::write_error(stream, "HTTP/1.1 404 Not Found", "Proxy parameters not set");
            return;
        }
    };

    // 1. Extract and decode the target remote URL from query params. The
    //    shared parser hands back the raw value precisely so this decode is
    //    the only one that happens.
    let remote_url = match request.query_param("remote_url") {
        Some(u) => match percent_encoding::percent_decode_str(u).decode_utf8() {
            Ok(decoded) => decoded.into_owned(),
            Err(_) => {
                http::write_error(
                    stream,
                    "HTTP/1.1 400 Bad Request",
                    "Invalid remote_url encoding",
                );
                return;
            }
        },
        None => params.remote_url.clone(),
    };

    // 2. Refuse to fetch anywhere but the origin the capture session is for.
    //
    //    `params.headers` carries whatever the Web Player harvested from the
    //    page the user was logged into — session cookies included. This
    //    endpoint used to fetch whichever URL the query string named and
    //    attach those headers to it, so a hostile or compromised upstream
    //    playlist naming `https://evil.example/x.m3u8` collected the victim's
    //    cookie for the streaming site. The same freedom made this a general
    //    SSRF primitive for anything holding the token: internal hosts,
    //    169.254.169.254, localhost services.
    //
    //    Origin equality rather than credential-stripping: there is no
    //    legitimate reason for this proxy to fetch a third party at all.
    //    Off-origin playlists are passed through to the player verbatim by
    //    `rewrite_playlist_to_absolute` and never routed here.
    if !same_origin(&params.remote_url, &remote_url) {
        log::warn!(
            "HLS proxy refused an off-origin playlist fetch: {}",
            crate::utils::redact::redact_url_for_log(&remote_url)
        );
        http::write_error(
            stream,
            "HTTP/1.1 403 Forbidden",
            "Playlist is not on the capture session's origin",
        );
        return;
    }

    // Redirects have to be confined too, not just the URL we were asked for.
    // reqwest follows up to ten by default, so an on-origin playlist that
    // 302s to an internal host — 169.254.169.254, a localhost service —
    // would be fetched and its body handed back, which is the SSRF this
    // endpoint's origin check exists to close. reqwest drops `Cookie` and
    // `Authorization` across hosts, but `params.headers` is whatever the
    // page carried, so a custom auth header would still travel.
    //
    // Same-origin hops are allowed rather than refusing redirects outright:
    // CDNs redirect within a host routinely, and breaking that would break
    // capture for no security gain.
    let session_origin = params.remote_url.clone();
    let client = match reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            if same_origin(&session_origin, attempt.url().as_str()) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            http::write_error(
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
            http::write_error(
                stream,
                "HTTP/1.1 502 Bad Gateway",
                &format!("Failed to fetch remote playlist: {e}"),
            );
            return;
        }
    };

    if !response.status().is_success() {
        let status = response.status();
        http::write_error(
            stream,
            &format!("HTTP/1.1 {status}"),
            &format!("Remote playlist request failed with status: {status}"),
        );
        return;
    }

    let text = match response.text() {
        Ok(t) => t,
        Err(e) => {
            http::write_error(
                stream,
                "HTTP/1.1 500 Internal Server Error",
                &format!("Failed to read remote playlist body: {e}"),
            );
            return;
        }
    };

    let body = rewrite_playlist_to_absolute(&text, &remote_url, params.port, &params.token);
    http::write_body(
        stream,
        "application/vnd.apple.mpegurl",
        PLAYLIST_CACHE,
        &body,
    );
}

/// Whether two URLs share a scheme, host and port.
///
/// Cookies are host-scoped, so host equality is the property that matters;
/// scheme and port are compared too because a downgrade to `http` or a
/// redirect to a different port on the same host is not something a capture
/// session ever needs and is not something we want to hand credentials to.
fn same_origin_urls(a: &url::Url, b: &url::Url) -> bool {
    a.scheme() == b.scheme()
        && a.host_str() == b.host_str()
        && a.port_or_known_default() == b.port_or_known_default()
}

/// Same, for the string form the session and the query string carry.
/// An unparseable URL on either side is not the session's origin.
fn same_origin(session_url: &str, candidate_url: &str) -> bool {
    match (url::Url::parse(session_url), url::Url::parse(candidate_url)) {
        (Ok(session), Ok(candidate)) => same_origin_urls(&session, &candidate),
        _ => false,
    }
}

/// Whether a URL names an HLS playlist rather than a media segment.
///
/// Classified on the final path segment's extension, not on substring
/// containment anywhere in the URL. The previous rule — "contains `.m3u8` or
/// `manifest/hls`, and does not contain `.ts` or `/file/seg.ts`" — was three
/// overlapping probes tuned to one CDN's URL shapes, and it decides whether
/// the session's credentials get attached, so a misfire is a security
/// question rather than a playback one. YouTube's segment paths embed
/// `index.m3u8` mid-path and end in `.ts`; reading the extension gets that
/// right without naming the CDN.
fn is_playlist_url(url: &url::Url) -> bool {
    let last_segment = url.path().rsplit('/').next().unwrap_or("");
    if let Some((_, extension)) = last_segment.rsplit_once('.') {
        return extension.eq_ignore_ascii_case("m3u8");
    }
    // The one documented exception: YouTube serves extensionless manifest
    // endpoints under `/api/manifest/hls_playlist/...`.
    last_segment.is_empty() && url.path().contains("/manifest/hls")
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

            // Route nested playlists back through our proxy so they are
            // fetched with the session's headers; everything else is the
            // player's business and is passed through untouched.
            //
            // Only same-origin playlists are proxied. An absolute URL on
            // another host is emitted verbatim: the proxy attaches the
            // capture session's cookies, and those belong to this origin
            // alone.
            let is_playlist_file = url::Url::parse(&abs_url_str)
                .map(|parsed| is_playlist_url(&parsed) && same_origin_urls(&base_url, &parsed))
                .unwrap_or(false);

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
    use std::io::{Read, Write};
    use std::thread;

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
        spawn_test_server_with_proxy(token, None)
    }

    /// Same, with the capture session's proxy parameters published — the
    /// state the credential-forwarding tests need.
    fn spawn_test_server_with_proxy(token: Option<&str>, proxy: Option<ProxyParams>) -> TestServer {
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
                Arc::new(Mutex::new(proxy.clone())),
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

    // ── Credential forwarding and SSRF ──────────────────────────────────
    //
    // `ProxyParams.headers` carries what the Web Player harvested from the
    // page the user was logged into, session cookies included. The proxy used
    // to fetch whichever URL its query string named and attach those headers
    // to it, so a playlist line pointing at an attacker's host collected the
    // victim's cookie — and the same freedom made the endpoint a general SSRF
    // primitive.

    fn session_params(port: u16, token: &str) -> ProxyParams {
        let mut headers = HashMap::new();
        headers.insert("Cookie".to_string(), "SID=super-secret-session".to_string());
        ProxyParams {
            remote_url: "https://stream.example/live/index.m3u8".to_string(),
            headers,
            port,
            token: token.to_string(),
        }
    }

    #[test]
    fn refuses_to_fetch_a_playlist_off_the_session_origin() {
        // A listener standing in for the attacker's host. If the proxy fetches
        // it, it accepts a connection; the test asserts it never does.
        let attacker = TcpListener::bind("127.0.0.1:0").expect("attacker listener");
        attacker.set_nonblocking(true).expect("nonblocking");
        let attacker_port = attacker.local_addr().expect("addr").port();

        let server = spawn_test_server_with_proxy(Some("t0ken"), Some(session_params(0, "t0ken")));
        let target = format!("http://127.0.0.1:{attacker_port}/steal.m3u8");
        let encoded =
            percent_encoding::utf8_percent_encode(&target, percent_encoding::NON_ALPHANUMERIC)
                .to_string();

        let status = request_status(
            server.port,
            &format!("/proxy_playlist.m3u8?token=t0ken&remote_url={encoded}"),
        );
        assert_eq!(
            status, "HTTP/1.1 403 Forbidden",
            "a playlist outside the capture session's origin must be refused"
        );

        // Give a would-be fetch time to land before concluding it never came.
        thread::sleep(Duration::from_millis(200));
        assert!(
            attacker.accept().is_err(),
            "the proxy connected to the attacker's host — credentials would have gone with it"
        );
    }

    #[test]
    fn a_redirect_off_the_session_origin_is_not_followed() {
        // The origin check on the requested URL is not enough on its own:
        // reqwest follows ten redirects by default, so an on-origin playlist
        // that 302s to an internal address would still be fetched and its
        // body returned. Two listeners stand in for the two hops.
        let redirector = TcpListener::bind("127.0.0.1:0").expect("redirector");
        let redirector_port = redirector.local_addr().expect("addr").port();
        let internal = TcpListener::bind("127.0.0.1:0").expect("internal service");
        internal.set_nonblocking(true).expect("nonblocking");
        let internal_port = internal.local_addr().expect("addr").port();

        // The first hop answers 302 to the "internal" host, which differs by
        // port — enough for `same_origin`, which compares scheme, host and
        // port.
        thread::spawn(move || {
            if let Ok((mut stream, _)) = redirector.accept() {
                let mut scratch = [0u8; 1024];
                let _ = stream.read(&mut scratch);
                let _ = stream.write_all(
                    format!(
                        "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{internal_port}/secret.m3u8\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    )
                    .as_bytes(),
                );
            }
        });

        let session = format!("http://127.0.0.1:{redirector_port}/live/index.m3u8");
        let mut params = session_params(0, "t0ken");
        params.remote_url = session.clone();
        let server = spawn_test_server_with_proxy(Some("t0ken"), Some(params));

        let encoded =
            percent_encoding::utf8_percent_encode(&session, percent_encoding::NON_ALPHANUMERIC)
                .to_string();
        let _ = try_request(
            server.port,
            &format!("/proxy_playlist.m3u8?token=t0ken&remote_url={encoded}"),
        );

        thread::sleep(Duration::from_millis(300));
        assert!(
            internal.accept().is_err(),
            "the proxy followed a redirect off the session's origin"
        );
    }

    #[test]
    fn off_origin_playlists_are_passed_through_rather_than_proxied() {
        // The rewriter is the other half of the same control: a playlist line
        // naming another host must reach the player as itself, never as a
        // local proxy URL that would be fetched with the session's cookies.
        let playlist = concat!(
            "#EXTM3U\n",
            "#EXTINF:5.000,\n",
            "variant.m3u8\n",
            "#EXTINF:5.000,\n",
            "https://evil.example/steal.m3u8\n",
        );
        let rewritten = rewrite_playlist_to_absolute(
            playlist,
            "https://stream.example/live/index.m3u8",
            8080,
            "tok",
        );
        let lines: Vec<&str> = rewritten.lines().collect();

        assert!(
            lines[2].starts_with("http://127.0.0.1:8080/proxy_playlist.m3u8"),
            "a same-origin variant is still proxied: {}",
            lines[2]
        );
        assert_eq!(
            lines[4], "https://evil.example/steal.m3u8",
            "an off-origin playlist must be passed through verbatim"
        );
    }

    #[test]
    fn same_origin_compares_scheme_host_and_port() {
        let session = "https://stream.example/live/index.m3u8";
        assert!(same_origin(session, "https://stream.example/live/v2.m3u8"));
        assert!(same_origin(
            session,
            "https://stream.example:443/other.m3u8"
        ));

        assert!(!same_origin(session, "https://evil.example/x.m3u8"));
        // A sibling CDN host is still a different host, and cookies are
        // host-scoped.
        assert!(!same_origin(session, "https://cdn.stream.example/x.m3u8"));
        // No cleartext downgrade, no port hop.
        assert!(!same_origin(session, "http://stream.example/x.m3u8"));
        assert!(!same_origin(session, "https://stream.example:8443/x.m3u8"));
        assert!(!same_origin(session, "not a url"));
    }

    #[test]
    fn playlists_are_classified_by_the_path_extension() {
        let is_playlist = |url: &str| is_playlist_url(&url::Url::parse(url).expect("url"));

        assert!(is_playlist("https://h/live/index.m3u8"));
        assert!(is_playlist("https://h/live/index.M3U8"));
        assert!(is_playlist("https://h/live/index.m3u8?token=abc"));
        // YouTube's extensionless manifest endpoint, the one documented
        // exception the substring rule existed for.
        assert!(is_playlist(
            "https://manifest.googlevideo.com/api/manifest/hls_playlist/expire/123/"
        ));

        // A segment whose path embeds `.m3u8` — the case that made the old
        // `contains(".m3u8")` rule need two negative probes to walk back.
        assert!(!is_playlist(
            "https://h/videoplayback/index.m3u8/sq/722/goap/lmt=1/file/seg.ts"
        ));
        assert!(!is_playlist("https://h/live/seg00001.ts"));
        assert!(!is_playlist("https://h/live/init.mp4"));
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
