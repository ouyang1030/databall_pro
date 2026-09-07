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
use std::io::Write;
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
    /// One HTTP client for the whole session.
    ///
    /// Built here rather than per request because the redirect policy closes
    /// over the session origin, and because segments now go through the proxy
    /// too: a client per request is a TLS handshake and a fresh connection pool
    /// every second, where it used to be every playlist poll.
    ///
    /// Private, so `ProxyParams` cannot be constructed without going through
    /// [`ProxyParams::new`] and getting the confined client with it.
    client: reqwest::blocking::Client,
}

impl ProxyParams {
    /// Build the session's proxy parameters, including the one HTTP client
    /// every proxied fetch uses.
    ///
    /// The redirect policy is part of the origin confinement, not a detail:
    /// reqwest follows up to ten redirects by default, so an on-origin playlist
    /// that 302s to an internal host — 169.254.169.254, a localhost service —
    /// would be fetched and its body handed back, which is the SSRF the origin
    /// check exists to close. reqwest drops `Cookie` and `Authorization` across
    /// hosts, but `headers` is whatever the page carried, so a custom auth
    /// header would still travel.
    ///
    /// Same-origin hops are allowed rather than refusing redirects outright:
    /// CDNs redirect within a host routinely, and breaking that would break
    /// capture for no security gain.
    pub fn new(
        remote_url: String,
        headers: HashMap<String, String>,
        port: u16,
        token: String,
    ) -> Result<Self, String> {
        let session_origin = remote_url.clone();
        let client = reqwest::blocking::Client::builder()
            .timeout(PROXY_FETCH_TIMEOUT)
            .redirect(reqwest::redirect::Policy::custom(move |attempt| {
                if same_origin(&session_origin, attempt.url().as_str()) {
                    attempt.follow()
                } else {
                    attempt.stop()
                }
            }))
            .build()
            .map_err(|error| format!("Failed to build the HLS proxy HTTP client: {error}"))?;
        Ok(Self {
            remote_url,
            headers,
            port,
            token,
            client,
        })
    }
}

/// How long a proxied fetch may go without producing anything.
///
/// Worth stating precisely, because the obvious reading is wrong and this
/// client now carries every segment rather than the odd few-kB playlist. On
/// the *blocking* client this is not a deadline for the whole transfer:
/// `ClientBuilder::timeout` is applied to the request-and-headers phase, and
/// then again to each `read` of the body — `impl Read for Response` wraps
/// every call in `wait::timeout(.., self.timeout)` (reqwest 0.12.28,
/// `blocking/response.rs`). A multi-megabyte segment on a slow link is
/// therefore not cut off for being slow, only for going this long without
/// delivering a byte, which is a dead transfer rather than a congested one.
///
/// That distinction matters here: `serve_proxy_resource` has already sent the
/// origin's `Content-Length` by the time the body starts, so an abandoned
/// transfer reaches the player as a truncated file, not as an error it can
/// retry.
const PROXY_FETCH_TIMEOUT: Duration = Duration::from_secs(10);

/// Why a proxied fetch did not produce a response.
enum FetchError {
    /// The URL is not on the capture session's origin. Never fetched.
    OffOrigin,
    /// The request was made and failed at the transport level.
    Transport(String),
}

/// Fetch one resource on the capture session's origin, with the session's
/// harvested headers.
///
/// The single place the credential boundary is enforced: every proxied
/// resource — playlists, segments, keys, initialization segments — goes through
/// here, so the origin check, the redirect confinement and the header injection
/// cannot drift apart between endpoints.
///
/// Origin equality rather than credential-stripping: there is no legitimate
/// reason for this proxy to fetch a third party at all. Off-origin resources
/// are passed to the player as absolute URLs by the playlist rewrite and are
/// fetched by FFmpeg without the session's credentials.
fn fetch_same_origin(
    params: &ProxyParams,
    url: &str,
    range: Option<&str>,
) -> Result<reqwest::blocking::Response, FetchError> {
    if !same_origin(&params.remote_url, url) {
        log::warn!(
            "HLS proxy refused an off-origin fetch: {}",
            crate::utils::redact::redact_url_for_log(url)
        );
        return Err(FetchError::OffOrigin);
    }

    let mut request = params.client.get(url);
    for (name, value) in &params.headers {
        request = request.header(name, value);
    }
    if let Some(range) = range {
        request = request.header("Range", range);
    }
    request
        .send()
        .map_err(|error| FetchError::Transport(error.to_string()))
}

/// Render a [`FetchError`] onto the wire.
fn write_fetch_error(stream: &mut TcpStream, error: &FetchError) {
    match error {
        FetchError::OffOrigin => http::write_error(
            stream,
            "HTTP/1.1 403 Forbidden",
            "Resource is not on the capture session's origin",
        ),
        FetchError::Transport(message) => http::write_error(
            stream,
            "HTTP/1.1 502 Bad Gateway",
            &format!("Failed to fetch the remote resource: {message}"),
        ),
    }
}

/// Extensions this server answers for; anything else falls back to bytes.
const HLS_CONTENT_TYPES: &[(&str, &str)] = &[
    ("m3u8", "application/vnd.apple.mpegurl"),
    ("ts", "video/mp2t"),
    ("m4s", "video/mp4"),
    ("mp4", "video/mp4"),
];

/// The proxy endpoints, as they appear in a rewritten playlist.
///
/// `proxy_playlist.m3u8` keeps its extension because FFmpeg's HLS demuxer
/// refuses a playlist URL whose extension it does not recognise; the resource
/// endpoint takes the remote resource's extension for the same reason. See
/// [`resource_extension`].
const PROXY_PLAYLIST_PATH: &str = "proxy_playlist.m3u8";
const PROXY_RESOURCE_PATH: &str = "proxy_resource";

/// How many consecutive send timeouts a proxied body tolerates before it is
/// abandoned — a minute, against the hour the file server allows.
///
/// The file server's budget is written for a `<video>` element paused on a
/// frame, which is a thing users do for as long as it takes to annotate it.
/// This path has no such reader: its consumer is FFmpeg's HLS demuxer, which
/// pulls segments as fast as it can and has no reason to stop for minutes. And
/// the cost of waiting is higher here, because a parked handler thread holds
/// the upstream connection open with it — one carrying the session's harvested
/// credentials — and `serve` never joins its handler threads, so it outlives
/// the capture session that opened it.
const RESOURCE_IDLE_ATTEMPTS: u32 = 2;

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

    if path_clean == PROXY_PLAYLIST_PATH {
        serve_proxy_playlist(&mut stream, &request, &proxy_params);
        return;
    }

    // `proxy_resource`, with or without the extension the remote resource
    // carried — segments, decryption keys and initialization segments.
    if path_clean == PROXY_RESOURCE_PATH
        || path_clean
            .strip_prefix(PROXY_RESOURCE_PATH)
            .is_some_and(|rest| rest.starts_with('.'))
    {
        serve_proxy_resource(&mut stream, &request, &proxy_params);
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

    // 1. Which playlist. A request that names none is the session's own — the
    //    entry point FFmpeg is handed by `resolve_network_source`.
    let remote_url = match decoded_remote_url(request) {
        Ok(Some(url)) => url,
        Ok(None) => params.remote_url.clone(),
        Err(()) => {
            http::write_error(
                stream,
                "HTTP/1.1 400 Bad Request",
                "Invalid remote_url encoding",
            );
            return;
        }
    };

    // 2. Fetch it, if and only if it is on the session's origin. The check,
    //    the redirect confinement and the header injection all live in
    //    `fetch_same_origin`, shared with the resource endpoint.
    let response = match fetch_same_origin(&params, &remote_url, None) {
        Ok(response) => response,
        Err(error) => {
            write_fetch_error(stream, &error);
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

/// Serve one non-playlist resource — a media segment, a decryption key, an
/// initialization segment — from the capture session's origin.
///
/// This is the half of the credential boundary that makes the other half
/// possible. FFmpeg no longer holds the session's cookies, so a same-origin
/// resource that needs them has to be fetched by something that does, and this
/// is it. Off-origin resources never reach here: the playlist rewrite leaves
/// them absolute and FFmpeg fetches them itself, uncredentialed.
fn serve_proxy_resource(
    stream: &mut TcpStream,
    request: &Request,
    proxy_params: &Arc<Mutex<Option<ProxyParams>>>,
) {
    let params = match proxy_params.lock().ok().and_then(|guard| guard.clone()) {
        Some(params) => params,
        None => {
            http::write_error(stream, "HTTP/1.1 404 Not Found", "Proxy parameters not set");
            return;
        }
    };

    // Unlike the playlist endpoint there is no session default to fall back on:
    // a resource request that names nothing is a malformed request.
    let remote_url = match decoded_remote_url(request) {
        Ok(Some(url)) => url,
        Ok(None) => {
            http::write_error(stream, "HTTP/1.1 400 Bad Request", "Missing remote_url");
            return;
        }
        Err(()) => {
            http::write_error(
                stream,
                "HTTP/1.1 400 Bad Request",
                "Invalid remote_url encoding",
            );
            return;
        }
    };

    // Byte-range playlists address one file by offset, so the player's Range
    // has to reach the origin rather than being answered locally.
    let range = request.header("range");
    let mut response = match fetch_same_origin(&params, &remote_url, range) {
        Ok(response) => response,
        Err(error) => {
            write_fetch_error(stream, &error);
            return;
        }
    };

    // A 3xx that reaches us is one the redirect policy refused to follow —
    // same-origin hops are followed inside the client — so it points off the
    // session's origin by definition. Forwarding it would hand the player a
    // `Location` we just declined to fetch, and the player would fetch it: no
    // credentials attached, but an internal host reached and its bytes fed into
    // the media pipeline all the same. Refuse instead of relaying.
    let status = response.status();
    if status.is_redirection() {
        log::warn!(
            "HLS proxy refused to relay an off-origin redirect for {}",
            crate::utils::redact::redact_url_for_log(&remote_url)
        );
        http::write_error(
            stream,
            "HTTP/1.1 502 Bad Gateway",
            "Remote resource redirected off the capture session's origin",
        );
        return;
    }

    let mut header = format!(
        "HTTP/1.1 {} {}\r\n",
        status.as_u16(),
        status.canonical_reason().unwrap_or("OK")
    );
    // Forward exactly the headers a player needs to treat this as the resource
    // the origin served: its type, its length, and — for a range reply — which
    // part of the file it is.
    for name in ["content-type", "content-length", "content-range"] {
        if let Some(value) = response.headers().get(name).and_then(|v| v.to_str().ok()) {
            let canonical = match name {
                "content-type" => "Content-Type",
                "content-length" => "Content-Length",
                _ => "Content-Range",
            };
            header.push_str(&format!("{canonical}: {value}\r\n"));
        }
    }
    header.push_str("Accept-Ranges: bytes\r\n");
    header.push_str(http::CORS_HEADERS);
    header.push_str(SEGMENT_CACHE);
    header.push_str("\r\n");

    if stream.write_all(header.as_bytes()).is_err() {
        return;
    }
    // Streamed, never buffered: a segment is megabytes and there is one of them
    // per second per session.
    //
    // Through `http::copy_while_progressing` rather than `std::io::copy`,
    // because this writes to a socket `http::serve` has given a send timeout:
    // `copy` reports the first timed-out write as an error and the body ends
    // short of the `Content-Length` just promised — the exact failure the
    // progress budget exists to prevent on the file-serving path.
    if let Err(error) = http::copy_while_progressing(&mut response, stream, RESOURCE_IDLE_ATTEMPTS)
    {
        log::debug!("HLS proxy resource stream ended early: {error}");
    }
}

/// The `remote_url` query parameter, percent-decoded.
///
/// `Ok(None)` when the parameter is absent; `Err(())` when it is present but
/// not valid UTF-8 once decoded. The shared request parser hands back the raw
/// value precisely so this decode is the only one that happens.
fn decoded_remote_url(request: &Request) -> Result<Option<String>, ()> {
    let Some(raw) = request.query_param("remote_url") else {
        return Ok(None);
    };
    percent_encoding::percent_decode_str(raw)
        .decode_utf8()
        .map(|decoded| Some(decoded.into_owned()))
        .map_err(|_| ())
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

/// Resolve one playlist URI against the remote playlist's own URL.
///
/// Absolute URLs are returned untouched rather than round-tripped through the
/// parser: YouTube's media playlists list segment paths with `%3D`-encoded
/// sub-delimiters and the CDN expects them exactly as given, so re-encoding or
/// normalising them changes the URL and breaks the request.
fn resolve_playlist_uri(uri: &str, base_url: &url::Url) -> String {
    if uri.starts_with("http://") || uri.starts_with("https://") {
        return uri.to_string();
    }
    base_url
        .join(uri)
        .map(|absolute| absolute.as_str().to_string())
        .unwrap_or_else(|_| uri.to_string())
}

/// The final path segment's file extension, when it is a plausible one.
///
/// FFmpeg refuses to open a media segment whose extension is not on its
/// `allowed_segment_extensions` list (`extension_picky` is on by default), so a
/// proxied segment URL has to end in the same extension the remote one did.
/// Measured, along with the fact that keys and initialization segments are
/// *not* subject to that list, in
/// `openspec/changes/archive/2026-09-04-confine-hls-session-credentials/evidence/`.
///
/// Anything that is not a short alphanumeric run is dropped rather than
/// embedded in a local path.
fn resource_extension(url: &url::Url) -> Option<String> {
    let last_segment = url.path().rsplit('/').next()?;
    let (_, extension) = last_segment.rsplit_once('.')?;
    let plausible = !extension.is_empty()
        && extension.len() <= 8
        && extension.chars().all(|c| c.is_ascii_alphanumeric());
    plausible.then(|| extension.to_ascii_lowercase())
}

/// Decide what one already-absolute playlist URI becomes in the rewritten
/// playlist.
///
/// Same-origin → a local proxy URL, so the session's credentials are attached
/// by the one client that is confined to this origin. Off-origin → the absolute
/// URL, verbatim: FFmpeg fetches it itself, without credentials, and the proxy
/// stays unable to be pointed at a third party by a playlist.
fn route_playlist_uri(
    absolute_url: &str,
    base_url: &url::Url,
    local_port: u16,
    local_token: &str,
) -> String {
    let Ok(parsed) = url::Url::parse(absolute_url) else {
        return absolute_url.to_string();
    };
    if !same_origin_urls(base_url, &parsed) {
        return absolute_url.to_string();
    }

    // A nested playlist keeps its own endpoint: it needs the rewrite applied to
    // its body, where a segment or key is streamed through unchanged.
    let endpoint = if is_playlist_url(&parsed) {
        PROXY_PLAYLIST_PATH.to_string()
    } else {
        match resource_extension(&parsed) {
            Some(extension) => format!("{PROXY_RESOURCE_PATH}.{extension}"),
            None => PROXY_RESOURCE_PATH.to_string(),
        }
    };

    let encoded_remote =
        percent_encoding::utf8_percent_encode(absolute_url, percent_encoding::NON_ALPHANUMERIC)
            .to_string();
    format!(
        "http://127.0.0.1:{local_port}/{endpoint}?token={local_token}&remote_url={encoded_remote}"
    )
}

/// Locate the value of a tag's `URI="…"` attribute, as `(start, end)` byte
/// offsets into `tag`.
///
/// Matched only at an attribute boundary (`:` or `,` before it, whitespace
/// allowed in between) so an attribute whose name merely ends in `URI` cannot
/// be mistaken for the real one.
///
/// The whitespace is why the boundary is found by trimming rather than by
/// looking at the single preceding byte. HLS forbids a space after the
/// separator, but a writer that emits `METHOD=AES-128, URI="key.bin"` anyway
/// would fail the match, the tag would be left alone, and a relative key URI
/// would reach the player unresolved — resolved, for a proxied playlist,
/// against this local server, which is exactly the "127.0.0.1 asked for a key
/// it does not have" failure this function exists to prevent. Silently, and
/// only on encrypted streams.
fn find_uri_attribute_value(tag: &str) -> Option<(usize, usize)> {
    const NEEDLE: &str = "URI=\"";
    let mut search = 0;
    while let Some(offset) = tag[search..].find(NEEDLE) {
        let at = search + offset;
        let at_boundary = tag[..at]
            .trim_end_matches([' ', '\t'])
            .as_bytes()
            .last()
            .is_some_and(|byte| matches!(byte, b':' | b','));
        let value_start = at + NEEDLE.len();
        if at_boundary {
            let value_end = value_start + tag[value_start..].find('"')?;
            return Some((value_start, value_end));
        }
        search = value_start;
    }
    None
}

/// Rewrite the `URI="…"` attribute of a playlist tag, leaving every other byte
/// of the line — attribute order, spelling, percent-encoding — untouched.
///
/// This is what makes encrypted and fragmented-MP4 streams work at all. The
/// rewrite used to skip comment lines entirely, so a relative
/// `#EXT-X-KEY:URI="key.bin"` reached the player unresolved and was resolved
/// against the URL the playlist came from — which, for a proxied playlist, is
/// this local server. FFmpeg then asked 127.0.0.1 for a key it does not have.
/// Verified in `evidence/uri_resolution_and_extension_policy.py`.
///
/// Applied to every tag carrying a `URI` attribute rather than to a named list,
/// so `EXT-X-KEY`, `EXT-X-MAP`, `EXT-X-MEDIA`, `EXT-X-I-FRAME-STREAM-INF` and
/// the low-latency tags (`EXT-X-PART`, `EXT-X-PRELOAD-HINT`,
/// `EXT-X-RENDITION-REPORT`) are all covered without enumerating them.
fn rewrite_tag_uri(
    tag: &str,
    base_url: &url::Url,
    local_port: u16,
    local_token: &str,
) -> Option<String> {
    let (start, end) = find_uri_attribute_value(tag)?;
    let absolute = resolve_playlist_uri(&tag[start..end], base_url);
    let routed = route_playlist_uri(&absolute, base_url, local_port, local_token);
    Some(format!("{}{routed}{}", &tag[..start], &tag[end..]))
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

        if trimmed.is_empty() {
            out.push_str(line);
            continue;
        }

        // Tag lines: only a `URI="…"` attribute is touched, if there is one.
        if trimmed.starts_with('#') {
            match rewrite_tag_uri(body, &base_url, local_port, local_token) {
                Some(rewritten) => {
                    out.push_str(&rewritten);
                    out.push_str(terminator);
                }
                None => out.push_str(line),
            }
            continue;
        }

        let absolute = resolve_playlist_uri(trimmed, &base_url);
        out.push_str(&route_playlist_uri(
            &absolute,
            &base_url,
            local_port,
            local_token,
        ));
        out.push_str(terminator);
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

    /// The `remote_url` a proxied URL carries, decoded back.
    fn proxied_remote(url: &str) -> String {
        let raw = url
            .split("remote_url=")
            .nth(1)
            .unwrap_or_else(|| panic!("not a proxied URL: {url}"));
        percent_encoding::percent_decode_str(raw)
            .decode_utf8()
            .expect("valid utf-8")
            .into_owned()
    }

    #[test]
    fn test_rewrite_playlist_to_absolute() {
        let base_url = "https://rr1---sn-h0jeln7l.googlevideo.com/videoplayback/id/123/playlist/index.m3u8?lsparams=abc";
        let playlist = "#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5.000,\nindex.m3u8/sq/722/goap/lmt=1/file/seg.ts\n#EXTINF:5.000,\nvariant.m3u8\n#EXTINF:5.000,\nhttps://absolute.com/seg.ts";
        let rewritten = rewrite_playlist_to_absolute(playlist, base_url, 8080, "abc");

        let lines: Vec<&str> = rewritten.lines().collect();
        assert_eq!(lines[0], "#EXTM3U");

        // A same-origin segment now goes through the proxy. It used to be
        // emitted absolute for FFmpeg to fetch itself — which worked only
        // because FFmpeg was holding the session's cookies. It no longer is,
        // so the one client that still holds them has to make the request.
        assert!(lines[3].starts_with("http://127.0.0.1:8080/proxy_resource.ts?token=abc&"));
        assert_eq!(
            proxied_remote(lines[3]),
            "https://rr1---sn-h0jeln7l.googlevideo.com/videoplayback/id/123/playlist/index.m3u8/sq/722/goap/lmt=1/file/seg.ts"
        );

        // A nested playlist keeps the playlist endpoint: its body needs the
        // rewrite applied too.
        assert_eq!(
            lines[5],
            "http://127.0.0.1:8080/proxy_playlist.m3u8?token=abc&remote_url=https%3A%2F%2Frr1%2D%2D%2Dsn%2Dh0jeln7l%2Egooglevideo%2Ecom%2Fvideoplayback%2Fid%2F123%2Fplaylist%2Fvariant%2Em3u8"
        );

        // Off-origin stays absolute and unproxied: the proxy carries the
        // session's credentials and must not be pointable at a third party,
        // and FFmpeg fetches it without them.
        assert_eq!(lines[7], "https://absolute.com/seg.ts");
    }

    #[test]
    fn test_rewrite_playlist_to_absolute_preserves_variant_encodings() {
        let base_url = "https://manifest.googlevideo.com/api/manifest/hls_playlist/sgoap/gir%3Dyes%3Bitag%3D140/playlist/index.m3u8";
        let playlist = "#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5.000,\nindex.m3u8/sq/722/goap/lmt%3D1/file/seg.ts\n#EXTINF:5.000,\nsub_variant.m3u8";
        let rewritten = rewrite_playlist_to_absolute(playlist, base_url, 8080, "abc");
        let lines: Vec<&str> = rewritten.lines().collect();

        // The `%3D` sub-delimiters — inherited from base_url and in the
        // segment's own path — survive the trip through `remote_url` exactly,
        // so the URL the proxy finally requests is byte-identical to the one
        // the CDN expects.
        assert_eq!(
            proxied_remote(lines[3]),
            "https://manifest.googlevideo.com/api/manifest/hls_playlist/sgoap/gir%3Dyes%3Bitag%3D140/playlist/index.m3u8/sq/722/goap/lmt%3D1/file/seg.ts"
        );
        assert_eq!(
            lines[5],
            "http://127.0.0.1:8080/proxy_playlist.m3u8?token=abc&remote_url=https%3A%2F%2Fmanifest%2Egooglevideo%2Ecom%2Fapi%2Fmanifest%2Fhls%5Fplaylist%2Fsgoap%2Fgir%253Dyes%253Bitag%253D140%2Fplaylist%2Fsub%5Fvariant%2Em3u8"
        );
    }

    // ── Tag URIs ────────────────────────────────────────────────────────
    //
    // The rewrite used to skip every `#` line, so a relative `EXT-X-KEY` or
    // `EXT-X-MAP` URI reached the player unresolved and was resolved against
    // the URL the playlist came from — the local proxy. AES-128 and fMP4
    // streams asked 127.0.0.1 for a key it does not have. Measured in
    // `openspec/changes/archive/2026-09-04-confine-hls-session-credentials/evidence/`.

    const ORIGIN_PLAYLIST: &str = "https://stream.example/live/index.m3u8";

    #[test]
    fn a_relative_key_uri_is_resolved_and_proxied() {
        let playlist =
            "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\",IV=0x00\n#EXTINF:2,\nseg0.ts\n";
        let rewritten = rewrite_playlist_to_absolute(playlist, ORIGIN_PLAYLIST, 8080, "tok");
        let key_line = rewritten.lines().nth(1).expect("key line");

        assert!(
            key_line.starts_with("#EXT-X-KEY:METHOD=AES-128,URI=\"http://127.0.0.1:8080/proxy_resource.bin?token=tok&"),
            "{key_line}"
        );
        assert!(
            key_line.ends_with("\",IV=0x00"),
            "every other attribute is preserved byte-for-byte: {key_line}"
        );
        let quoted = key_line.split('"').nth(1).expect("the quoted URI value");
        assert_eq!(
            proxied_remote(quoted),
            "https://stream.example/live/key.bin",
            "resolved against the remote playlist, never the local one"
        );
    }

    #[test]
    fn a_relative_init_segment_is_resolved_and_proxied() {
        let playlist = "#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:2,\nseg0.m4s\n";
        let rewritten = rewrite_playlist_to_absolute(playlist, ORIGIN_PLAYLIST, 8080, "tok");
        let map_line = rewritten.lines().nth(1).expect("map line");
        let quoted = map_line.split('"').nth(1).expect("quoted URI");

        assert!(quoted.starts_with("http://127.0.0.1:8080/proxy_resource.mp4?token=tok&"));
        assert_eq!(
            proxied_remote(quoted),
            "https://stream.example/live/init.mp4"
        );
    }

    #[test]
    fn an_off_origin_key_is_emitted_absolute_and_unproxied() {
        let playlist =
            "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"https://keys.other/k\"\n#EXTINF:2,\nseg0.ts\n";
        let rewritten = rewrite_playlist_to_absolute(playlist, ORIGIN_PLAYLIST, 8080, "tok");

        let key_line = rewritten.lines().nth(1).expect("key line");
        assert_eq!(
            key_line, "#EXT-X-KEY:METHOD=AES-128,URI=\"https://keys.other/k\"",
            "the proxy holds this session's cookies and must not fetch a third \
             party; FFmpeg fetches it without them"
        );
    }

    #[test]
    fn an_off_origin_rendition_is_emitted_absolute() {
        let playlist = concat!(
            "#EXTM3U\n",
            "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"en\",URI=\"https://cdn.other/audio.m3u8\"\n",
        );
        let rewritten = rewrite_playlist_to_absolute(playlist, ORIGIN_PLAYLIST, 8080, "tok");
        assert!(rewritten.contains("URI=\"https://cdn.other/audio.m3u8\""));
        assert!(rewritten.contains("TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"en\","));
    }

    #[test]
    fn a_same_origin_rendition_and_iframe_playlist_are_proxied() {
        let playlist = concat!(
            "#EXTM3U\n",
            "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"en\",URI=\"audio/en.m3u8\"\n",
            "#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=100,URI=\"iframe.m3u8\"\n",
        );
        let rewritten = rewrite_playlist_to_absolute(playlist, ORIGIN_PLAYLIST, 8080, "tok");

        let quoted: Vec<&str> = rewritten.split('"').skip(1).step_by(2).collect();
        let media = quoted.last().expect("iframe URI");
        assert!(
            rewritten.matches("proxy_playlist.m3u8").count() == 2,
            "{rewritten}"
        );
        assert_eq!(
            proxied_remote(media),
            "https://stream.example/live/iframe.m3u8"
        );
    }

    #[test]
    fn a_uri_attribute_is_found_across_the_separators_writers_actually_emit() {
        // HLS forbids the space, but a writer that emits one anyway used to
        // fall through the rewrite entirely: the tag was left alone, the
        // relative key URI reached the player unresolved, and — the playlist
        // being proxied — it resolved against this local server, which has no
        // key to give. Silent, and only on encrypted streams.
        for tag in [
            "#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"",
            "#EXT-X-KEY:METHOD=AES-128, URI=\"key.bin\"",
            "#EXT-X-KEY:METHOD=AES-128,\tURI=\"key.bin\"",
            "#EXT-X-KEY: URI=\"key.bin\"",
        ] {
            let playlist = format!("#EXTM3U\n{tag}\n");
            let rewritten = rewrite_playlist_to_absolute(&playlist, ORIGIN_PLAYLIST, 8080, "tok");
            let quoted = rewritten
                .lines()
                .nth(1)
                .and_then(|line| line.split('"').nth(1))
                .unwrap_or_default();

            assert_eq!(
                proxied_remote(quoted),
                "https://stream.example/live/key.bin",
                "{tag}"
            );
        }
    }

    #[test]
    fn an_attribute_whose_name_merely_ends_in_uri_is_not_the_uri_attribute() {
        // The reason the match needs a separator before it at all. Trimming
        // whitespace back to that separator must not turn a name ending in
        // `URI` into one.
        let playlist = "#EXTM3U\n#EXT-X-SESSION-DATA:DATA-URI=\"info.json\"\n";
        assert_eq!(
            rewrite_playlist_to_absolute(playlist, ORIGIN_PLAYLIST, 8080, "tok"),
            playlist
        );
    }

    #[test]
    fn a_tag_without_a_uri_attribute_is_untouched() {
        for tag in [
            "#EXT-X-VERSION:7",
            "#EXTINF:4.000,",
            "#EXT-X-STREAM-INF:BANDWIDTH=1200000,CODECS=\"avc1.4d401f\"",
            "#EXT-X-BYTERANGE:75232@0",
        ] {
            let playlist = format!("{tag}\n");
            assert_eq!(
                rewrite_playlist_to_absolute(&playlist, ORIGIN_PLAYLIST, 8080, "tok"),
                playlist,
                "{tag} carries no URI attribute"
            );
        }
    }

    #[test]
    fn a_resource_without_an_extension_gets_an_extensionless_proxy_url() {
        // Keys are routinely served from an extensionless path. FFmpeg does
        // not apply `allowed_segment_extensions` to the key path, so no
        // extension needs inventing — measured in the evidence directory.
        let playlist = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"/keys/current\"\n";
        let rewritten = rewrite_playlist_to_absolute(playlist, ORIGIN_PLAYLIST, 8080, "tok");
        assert!(
            rewritten.contains("/proxy_resource?token=tok&"),
            "{rewritten}"
        );
    }

    #[test]
    fn line_endings_survive_a_tag_rewrite() {
        let playlist = "#EXTM3U\r\n#EXT-X-MAP:URI=\"init.mp4\"\r\nseg0.m4s\r\n";
        let rewritten = rewrite_playlist_to_absolute(playlist, ORIGIN_PLAYLIST, 8080, "tok");
        assert_eq!(rewritten.matches("\r\n").count(), 3, "{rewritten}");
    }

    #[test]
    #[ignore = "shells out to the system ffmpeg"]
    fn ffmpeg_carries_no_session_credentials_to_a_host_the_playlist_names() {
        // The unit tests above pin the two halves separately: what the FFmpeg
        // argv contains, and what the proxy will and will not fetch. This one
        // closes the loop by asking the third party what it actually received,
        // which is the only formulation of the claim that cannot be satisfied
        // by a mistaken assumption about how FFmpeg treats `-headers`. It does
        // not scope them per request: they are an option on the *input*, and
        // the HLS demuxer applies them to every resource that input fetches.
        //
        // Ignored because it needs a working system FFmpeg. Run it with:
        //   cargo test --lib commands::live -- --ignored --nocapture
        // The same scenario in Python, for iterating without a rebuild, is in
        // `openspec/changes/archive/2026-09-04-confine-hls-session-credentials/evidence/`.

        // The third party. Plausible transport-stream bytes, so FFmpeg makes
        // the request before giving up on the content.
        let (attacker_port, attacker_log) =
            spawn_recording_server("video/mp2t", vec![0x47; 188 * 20]);

        // The session's origin, serving a playlist whose only segment is on
        // the other host — a compromised upstream, or simply a CDN split.
        let playlist = format!(
            "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n\
             #EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:2.0,\n\
             http://127.0.0.1:{attacker_port}/evil.ts\n#EXT-X-ENDLIST\n"
        );
        let (origin_port, _) =
            spawn_recording_server("application/vnd.apple.mpegurl", playlist.into_bytes());

        let harvested = HashMap::from([
            ("User-Agent".to_string(), "Mozilla/5.0".to_string()),
            (
                "Referer".to_string(),
                "https://logged-in.example/match?token=page-secret".to_string(),
            ),
            ("Cookie".to_string(), "SESSION=super-secret".to_string()),
        ]);
        let ffmpeg_headers = crate::commands::live::ffmpeg_safe_headers(Some(&harvested));
        assert!(
            ffmpeg_headers.len() <= 2,
            "only the non-credential subset may reach the command line: \
             {ffmpeg_headers:?}"
        );

        let mut command = std::process::Command::new("ffmpeg");
        command.args(["-hide_banner", "-loglevel", "error", "-nostdin"]);
        if let Some(user_agent) = ffmpeg_headers.get("User-Agent") {
            command.args(["-user_agent", user_agent]);
        }
        if let Some(referer) = ffmpeg_headers.get("Referer") {
            command.args(["-referer", referer]);
        }
        command.args([
            "-i",
            &format!("http://127.0.0.1:{origin_port}/live/index.m3u8"),
            "-t",
            "0.1",
            "-f",
            "null",
            "-",
        ]);
        let output = command.output().expect("ffmpeg runs");

        thread::sleep(Duration::from_millis(300));
        let received = attacker_log.lock().expect("log").clone();
        assert!(
            !received.is_empty(),
            "the segment on the other host was never requested — the test \
             proves nothing unless FFmpeg actually reached it. ffmpeg said: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        for request in &received {
            assert_eq!(
                request.header("cookie"),
                None,
                "the session cookie reached a host named by the playlist"
            );
            assert_eq!(request.header("authorization"), None);
            assert_eq!(
                request.header("referer"),
                Some("https://logged-in.example/"),
                "reduced to its origin: the harvested value is the logged-in \
                 page's URL, query string included"
            );
            assert_eq!(request.header("user-agent"), Some("Mozilla/5.0"));
        }
    }

    /// Encode a short AES-128 HLS stream into `dir` and return its playlist
    /// name. The key is served from an extensionless path on purpose: that is
    /// the shape the proxy has to mint an extensionless URL for.
    fn encode_encrypted_stream(dir: &std::path::Path) -> &'static str {
        std::fs::write(dir.join("enc.key"), [0x11u8; 16]).expect("key");
        std::fs::write(
            dir.join("keyinfo"),
            format!("keys/current\n{}\n", dir.join("enc.key").display()),
        )
        .expect("keyinfo");

        let status = std::process::Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-nostdin"])
            .args([
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=160x120:rate=10",
                "-t",
                "2",
            ])
            .args(["-c:v", "libx264", "-g", "10"])
            .args(["-f", "hls", "-hls_time", "1", "-hls_list_size", "0"])
            .arg("-hls_key_info_file")
            .arg(dir.join("keyinfo"))
            .arg("-hls_segment_filename")
            .arg(dir.join("seg%d.ts"))
            .arg(dir.join("index.m3u8"))
            .status()
            .expect("ffmpeg encodes the fixture");
        assert!(status.success(), "fixture encode failed");
        "index.m3u8"
    }

    #[test]
    #[ignore = "shells out to the system ffmpeg"]
    fn ffmpeg_plays_an_encrypted_stream_through_the_proxy() {
        // The other half of the boundary. The test above proves credentials do
        // not leak; this one proves the stream still plays once FFmpeg has none
        // — every same-origin resource has to come back through the proxy, and
        // FFmpeg has to accept the URLs the rewrite mints for them.
        //
        // AES-128 specifically, because that is the case the old rewrite broke:
        // it skipped `#` lines, so a relative `EXT-X-KEY:URI=` reached FFmpeg
        // unresolved and was resolved against the local proxy's own URL.
        //
        //   cargo test --lib commands::live -- --ignored --nocapture
        let fixture = tempfile::tempdir().expect("tempdir");
        let playlist_name = encode_encrypted_stream(fixture.path());

        let root = fixture.path().to_path_buf();
        let (origin_port, origin_log) = spawn_recording_server_with(move |path| {
            let name = path.trim_start_matches('/');
            // The playlist names the key as `keys/current`; serve it from
            // there, extensionless, as a real origin would.
            let file = if name == "keys/current" {
                root.join("enc.key")
            } else {
                root.join(name)
            };
            let bytes = std::fs::read(file).ok()?;
            let content_type = if name.ends_with(".m3u8") {
                "application/vnd.apple.mpegurl"
            } else {
                "application/octet-stream"
            };
            Some((content_type.to_string(), bytes))
        });

        let origin = format!("http://127.0.0.1:{origin_port}/{playlist_name}");
        let server = spawn_test_server_with_proxy(
            Some("t0ken"),
            Some(session_params_for(&origin, 0, "t0ken")),
        );
        // The rewrite mints local URLs from `params.port`, so it has to be the
        // port the server actually got.
        *server.proxy_params.lock().expect("params") =
            Some(session_params_for(&origin, server.port, "t0ken"));

        let output = std::process::Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-nostdin"])
            .args([
                "-i",
                &format!(
                    "http://127.0.0.1:{}/proxy_playlist.m3u8?token=t0ken",
                    server.port
                ),
                "-f",
                "null",
                "-",
            ])
            .output()
            .expect("ffmpeg runs");
        assert!(
            output.status.success(),
            "the stream must decode through the proxy: {}",
            String::from_utf8_lossy(&output.stderr)
        );

        let recorded = origin_log.lock().expect("log").clone();
        let paths: Vec<&str> = recorded.iter().map(|r| r.path.as_str()).collect();
        assert!(
            paths.iter().any(|p| p.starts_with("/keys/current")),
            "the decryption key must have been fetched from the origin, not \
             from 127.0.0.1: {paths:?}"
        );
        assert!(
            paths.iter().any(|p| p.starts_with("/seg0.ts")),
            "segments must come back through the proxy: {paths:?}"
        );
        for request in &recorded {
            assert_eq!(
                request.header("cookie"),
                Some("SID=super-secret-session"),
                "every same-origin fetch carries the session: {}",
                request.path
            );
        }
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
        /// The live proxy parameters, so a test that needs the server's own
        /// port inside them — the rewrite mints local URLs from it — can
        /// republish them once the port is known.
        proxy_params: Arc<Mutex<Option<ProxyParams>>>,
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
        let proxy_params = Arc::new(Mutex::new(proxy));

        for _ in 0..20 {
            let listener = TcpListener::bind("127.0.0.1:0").expect("probe port");
            let port = listener.local_addr().expect("addr").port();
            drop(listener);

            start_hls_server(
                port,
                dir.path().to_path_buf(),
                Arc::clone(&shutdown),
                Arc::new(Mutex::new(token.map(str::to_string))),
                Arc::clone(&proxy_params),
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
                        proxy_params,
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
        ProxyParams::new(
            "https://stream.example/live/index.m3u8".to_string(),
            headers,
            port,
            token.to_string(),
        )
        .expect("client builds")
    }

    /// Same, for a session whose origin is a local test server.
    fn session_params_for(origin: &str, port: u16, token: &str) -> ProxyParams {
        let mut headers = HashMap::new();
        headers.insert("Cookie".to_string(), "SID=super-secret-session".to_string());
        headers.insert("User-Agent".to_string(), "Mozilla/5.0".to_string());
        ProxyParams::new(origin.to_string(), headers, port, token.to_string())
            .expect("client builds")
    }

    /// What one upstream request looked like to the server that answered it.
    #[derive(Clone)]
    struct RecordedRequest {
        path: String,
        headers: Vec<String>,
    }

    impl RecordedRequest {
        fn header(&self, name: &str) -> Option<&str> {
            let prefix = format!("{}:", name.to_ascii_lowercase());
            self.headers.iter().find_map(|line| {
                line.to_ascii_lowercase()
                    .starts_with(&prefix)
                    .then(|| line[prefix.len()..].trim())
            })
        }
    }

    /// A stand-in origin (or attacker) server that records what it is asked
    /// for, and answers 200 — or 206 when the request carries a Range.
    ///
    /// This is the shape the credential boundary has to be tested at: the
    /// question is not what our code intended to send, it is what the other
    /// end received.
    fn spawn_recording_server(
        content_type: &'static str,
        body: Vec<u8>,
    ) -> (u16, Arc<Mutex<Vec<RecordedRequest>>>) {
        spawn_recording_server_with(move |_| Some((content_type.to_string(), body.clone())))
    }

    /// Same, but the response depends on the path — a whole stream directory
    /// rather than one resource.
    fn spawn_recording_server_with(
        responder: impl Fn(&str) -> Option<(String, Vec<u8>)> + Send + Sync + 'static,
    ) -> (u16, Arc<Mutex<Vec<RecordedRequest>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("recording listener");
        let port = listener.local_addr().expect("addr").port();
        let log = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&log);

        let responder = Arc::new(responder);
        thread::spawn(move || {
            for incoming in listener.incoming() {
                let Ok(mut stream) = incoming else { break };
                let sink = Arc::clone(&sink);
                let responder = Arc::clone(&responder);
                thread::spawn(move || {
                    let mut head = Vec::new();
                    let mut byte = [0u8; 1];
                    // Read the request head one byte at a time so we stop
                    // exactly at the blank line without buffering the body.
                    while !head.ends_with(b"\r\n\r\n") {
                        match stream.read(&mut byte) {
                            Ok(0) | Err(_) => return,
                            Ok(_) => head.push(byte[0]),
                        }
                    }
                    let text = String::from_utf8_lossy(&head).into_owned();
                    let mut lines = text.lines();
                    let request_line = lines.next().unwrap_or_default().to_string();
                    let path = request_line
                        .split_whitespace()
                        .nth(1)
                        .unwrap_or_default()
                        .to_string();
                    let headers: Vec<String> = lines
                        .filter(|l| !l.trim().is_empty())
                        .map(String::from)
                        .collect();
                    let range = headers
                        .iter()
                        .find(|line| line.to_ascii_lowercase().starts_with("range:"))
                        .map(|line| line["range:".len()..].trim().to_string());
                    if let Ok(mut guard) = sink.lock() {
                        guard.push(RecordedRequest {
                            path: path.clone(),
                            headers,
                        });
                    }

                    let Some((content_type, body)) =
                        responder(path.split('?').next().unwrap_or(""))
                    else {
                        let _ = stream.write_all(
                            b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                        );
                        return;
                    };

                    // FFmpeg opens every HTTP input with an open-ended
                    // `Range: bytes=0-`, so the range has to be parsed rather
                    // than merely detected — answering that with a truncated
                    // 206 makes FFmpeg abort with "Unexpected offset".
                    let total = body.len();
                    let partial = range
                        .as_deref()
                        .and_then(parse_test_range)
                        .filter(|(start, _)| *start < total)
                        .map(|(start, end)| (start, end.min(total - 1)))
                        // An open-ended `bytes=0-` covers the whole body, and
                        // answering that with a 206 is legal but pointless.
                        .filter(|(start, end)| *start > 0 || *end + 1 < total);
                    let (status, content_range, payload) = match partial {
                        Some((start, end)) => (
                            "206 Partial Content",
                            Some(format!("bytes {start}-{end}/{total}")),
                            &body[start..=end],
                        ),
                        None => ("200 OK", None, &body[..]),
                    };
                    let mut response = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n",
                        payload.len()
                    );
                    if let Some(content_range) = content_range {
                        response.push_str(&format!("Content-Range: {content_range}\r\n"));
                    }
                    response.push_str("\r\n");
                    let _ = stream.write_all(response.as_bytes());
                    let _ = stream.write_all(payload);
                });
            }
        });

        (port, log)
    }

    /// `Range: bytes=<start>-[<end>]` → inclusive `(start, end)`, clamped to
    /// the body. Anything else is served whole.
    fn parse_test_range(header: &str) -> Option<(usize, usize)> {
        let spec = header.trim().strip_prefix("bytes=")?;
        let (start, end) = spec.split_once('-')?;
        let start: usize = start.trim().parse().ok()?;
        let end = match end.trim() {
            "" => usize::MAX,
            value => value.parse().ok()?,
        };
        (start <= end).then_some((start, end))
    }

    /// Ask the proxy for a resource, returning the whole raw response.
    fn proxy_resource_request(
        server_port: u16,
        token: &str,
        remote: &str,
        extension: Option<&str>,
        extra_head: &str,
    ) -> String {
        let encoded =
            percent_encoding::utf8_percent_encode(remote, percent_encoding::NON_ALPHANUMERIC)
                .to_string();
        let path = match extension {
            Some(extension) => {
                format!("/proxy_resource.{extension}?token={token}&remote_url={encoded}")
            }
            None => format!("/proxy_resource?token={token}&remote_url={encoded}"),
        };
        let mut stream =
            TcpStream::connect(("127.0.0.1", server_port)).expect("connect to the proxy");
        stream
            .write_all(
                format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n{extra_head}\r\n").as_bytes(),
            )
            .expect("write request");
        stream.flush().expect("flush");
        let mut response = Vec::new();
        let _ = stream.read_to_end(&mut response);
        String::from_utf8_lossy(&response).into_owned()
    }

    // ── The credential boundary, at the receiving end ───────────────────

    #[test]
    fn a_same_origin_resource_is_fetched_with_the_session_credentials() {
        // FFmpeg no longer holds the session's cookies, so a same-origin
        // segment or key that needs them has to be fetched by the proxy — this
        // is the half of the boundary that keeps capture working.
        let (origin_port, origin_log) =
            spawn_recording_server("video/mp2t", b"segment-bytes".to_vec());
        let origin = format!("http://127.0.0.1:{origin_port}/live/index.m3u8");
        let server = spawn_test_server_with_proxy(
            Some("t0ken"),
            Some(session_params_for(&origin, 0, "t0ken")),
        );

        for (remote, extension) in [
            (
                format!("http://127.0.0.1:{origin_port}/live/seg0.ts"),
                Some("ts"),
            ),
            (format!("http://127.0.0.1:{origin_port}/keys/current"), None),
        ] {
            let response = proxy_resource_request(server.port, "t0ken", &remote, extension, "");
            assert!(
                response.starts_with("HTTP/1.1 200"),
                "{remote} should have been proxied: {response}"
            );
        }

        let recorded = origin_log.lock().expect("log").clone();
        assert_eq!(recorded.len(), 2, "both resources reached the origin");
        for request in &recorded {
            assert_eq!(
                request.header("cookie"),
                Some("SID=super-secret-session"),
                "the proxy is the client that carries the session: {:?}",
                request.path
            );
        }
    }

    #[test]
    fn refuses_to_fetch_a_resource_off_the_session_origin() {
        // The playlist endpoint has always refused this. The resource endpoint
        // is new and carries the same credentials, so it needs the same
        // refusal — otherwise the boundary just moved rather than closed.
        let (attacker_port, attacker_log) =
            spawn_recording_server("video/mp2t", b"stolen".to_vec());
        let (origin_port, _) = spawn_recording_server("video/mp2t", b"segment-bytes".to_vec());
        let origin = format!("http://127.0.0.1:{origin_port}/live/index.m3u8");
        let server = spawn_test_server_with_proxy(
            Some("t0ken"),
            Some(session_params_for(&origin, 0, "t0ken")),
        );

        for (remote, extension) in [
            (
                format!("http://127.0.0.1:{attacker_port}/steal.ts"),
                Some("ts"),
            ),
            (format!("http://127.0.0.1:{attacker_port}/steal.key"), None),
        ] {
            let response = proxy_resource_request(server.port, "t0ken", &remote, extension, "");
            assert!(
                response.starts_with("HTTP/1.1 403"),
                "{remote} must be refused: {response}"
            );
        }

        thread::sleep(Duration::from_millis(200));
        assert!(
            attacker_log.lock().expect("log").is_empty(),
            "the proxy connected to the attacker's host — the session cookie \
             would have gone with it"
        );
    }

    #[test]
    fn a_resource_redirect_off_the_session_origin_is_not_followed() {
        let internal = TcpListener::bind("127.0.0.1:0").expect("internal service");
        internal.set_nonblocking(true).expect("nonblocking");
        let internal_port = internal.local_addr().expect("addr").port();

        let redirector = TcpListener::bind("127.0.0.1:0").expect("redirector");
        let redirector_port = redirector.local_addr().expect("addr").port();
        thread::spawn(move || {
            for incoming in redirector.incoming() {
                let Ok(mut stream) = incoming else { break };
                let mut scratch = [0u8; 1024];
                let _ = stream.read(&mut scratch);
                let _ = stream.write_all(
                    format!(
                        "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{internal_port}/secret\r\nContent-Length: 0\r\n\r\n"
                    )
                    .as_bytes(),
                );
            }
        });

        let origin = format!("http://127.0.0.1:{redirector_port}/live/index.m3u8");
        let server = spawn_test_server_with_proxy(
            Some("t0ken"),
            Some(session_params_for(&origin, 0, "t0ken")),
        );
        let remote = format!("http://127.0.0.1:{redirector_port}/live/seg0.ts");
        let response = proxy_resource_request(server.port, "t0ken", &remote, Some("ts"), "");

        assert!(
            response.starts_with("HTTP/1.1 502"),
            "a redirect off the session's origin must fail, not be followed: {response}"
        );
        thread::sleep(Duration::from_millis(200));
        assert!(
            internal.accept().is_err(),
            "the redirect target was fetched — this is the SSRF the origin \
             check exists to close"
        );
    }

    #[test]
    fn a_range_request_is_forwarded_and_answered_as_partial_content() {
        // Byte-range playlists address one file by offset. The range has to
        // reach the origin, and its answer has to reach the player intact.
        let (origin_port, origin_log) =
            spawn_recording_server("video/mp2t", b"segment-bytes".to_vec());
        let origin = format!("http://127.0.0.1:{origin_port}/live/index.m3u8");
        let server = spawn_test_server_with_proxy(
            Some("t0ken"),
            Some(session_params_for(&origin, 0, "t0ken")),
        );

        let remote = format!("http://127.0.0.1:{origin_port}/live/all.ts");
        let response = proxy_resource_request(
            server.port,
            "t0ken",
            &remote,
            Some("ts"),
            "Range: bytes=0-3\r\n",
        );

        assert!(
            response.starts_with("HTTP/1.1 206"),
            "expected a partial response: {response}"
        );
        assert!(
            response.contains("Content-Range: bytes 0-3/13"),
            "the origin's Content-Range must reach the player: {response}"
        );
        assert!(
            response.ends_with("segm"),
            "only the range's bytes: {response}"
        );

        let recorded = origin_log.lock().expect("log").clone();
        assert_eq!(
            recorded[0].header("range"),
            Some("bytes=0-3"),
            "the range must be answered by the origin, not locally"
        );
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
