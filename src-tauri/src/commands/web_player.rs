//! Web Player capture flow — open an external page inside a Tauri WebviewWindow,
//! hook its `fetch` / `XMLHttpRequest` traffic via an initialization script, and
//! when the page emits an HLS manifest (`.m3u8`) or DASH manifest (`.mpd`) the
//! script invokes [`report_detected_stream`] which:
//!
//!   1. Emits a `web-player-stream-detected` event to the main window so the
//!      New-Live-Project dialog can fill its form.
//!   2. Closes the helper window so the user is back on the dialog without
//!      having to dismiss the browser themselves.
//!
//! This module deliberately ships **only** the manifest detection path. We do
//! not hand back segment URLs (`.m4s`, `.ts`) — those are useless on their own
//! to FFmpeg and would just race the manifest report.
//!
//! ## Why an injected script instead of `with_web_resource_request_handler`
//!
//! Tauri/wry's resource-request handler is well-supported only on Windows
//! (WebView2) and Linux (WebKitGTK); on macOS (WKWebView) it requires custom
//! URL-scheme handlers that don't fire for HTTPS traffic. An `initialization_script`
//! runs in the page's own JS context on every platform Tauri targets, so the
//! same code base works everywhere — at the cost of seeing only JS-initiated
//! requests, which is what every modern HLS/DASH player uses anyway.

use crate::commands::live::validate_stream_url;
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use specta::specta;
use specta::Type;
use std::collections::HashMap;
use tauri::{AppHandle, Emitter, Manager};

/// Window label for the helper browser. Single-instance — opening a second
/// time closes the first so the user doesn't end up with a pile of orphan
/// windows after re-trying detection.
pub(crate) const WEB_PLAYER_LABEL: &str = "web-player";

/// Event name the main window listens on. Payload: [`StreamDetectedPayload`].
pub(crate) const STREAM_DETECTED_EVENT: &str = "web-player-stream-detected";

/// Emitted to the main window once a manifest URL has been intercepted.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct StreamDetectedPayload {
    /// Absolute manifest URL (`.m3u8` or `.mpd`).
    pub url: String,
    /// Request context for the stream: `User-Agent` and `Referer` from the
    /// page, and a `Cookie` built by [`scoped_cookie_header`] — the cookies
    /// the browser itself would send to the stream URL, HttpOnly ones
    /// included, read from the native cookie store.
    pub headers: HashMap<String, String>,
}

/// JavaScript injected into the helper browser before any page script runs.
///
/// Wrapper plan:
///   - intercept `fetch(input, init)` and `XMLHttpRequest.open(method, url)`
///   - filter URLs matching `\.(m3u8|mpd)(\?|$|#)`
///   - resolve relative URLs against `document.baseURI`
///   - report the **first** match per absolute URL (suppress duplicates from
///     master/variant playlist refreshes)
///   - hand the result to `__TAURI_INTERNALS__.invoke('report_detected_stream', …)`
///
/// Header capture is best-effort: `navigator.userAgent` + `document.cookie`
/// (non-HttpOnly only) + the current page URL as `Referer`. These three cover
/// the typical UA-allowlisting / Referer-pinning / signed-URL combinations
/// public sports streams use.
const INIT_SCRIPT: &str = r#"
(function() {
  if (window.__dbpStreamHookInstalled) return;
  window.__dbpStreamHookInstalled = true;

  // Only manifests — segment URLs (m4s/ts) are useless to FFmpeg on their
  // own and would race the manifest event we actually want.
  // Also supports YouTube's HLS/DASH manifest URL patterns (googlevideo.com).
  const MANIFEST_RE = /(\.(m3u8|mpd)|manifest\/(hls_variant|hls_playlist|dash))(\?|$|#|\/)/i;
  const reported = new Set();
  let pollInterval = null;

  function postDetection(url) {
    try {
      const abs = new URL(url, document.baseURI).toString();
      if (reported.has(abs)) return;
      reported.add(abs);
      if (pollInterval) clearInterval(pollInterval);

      const headers = {
        'User-Agent': navigator.userAgent,
        'Referer': window.location.href,
      };
      if (document.cookie) headers['Cookie'] = document.cookie;

      if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) {
        window.__TAURI_INTERNALS__.invoke('report_detected_stream', { url: abs, headers });
      } else {
        // Dev fallback: visible in the embedded browser's devtools.
        console.warn('[dbp] stream detected but no Tauri IPC:', abs);
      }
    } catch (e) {
      console.warn('[dbp] stream detection failed:', e);
    }
  }

  function checkEmbeddedResponse() {
    try {
      const response = window.ytInitialPlayerResponse;
      if (response && response.streamingData) {
        const sd = response.streamingData;
        if (sd.hlsManifestUrl) {
          postDetection(sd.hlsManifestUrl);
        } else if (sd.dashManifestUrl) {
          postDetection(sd.dashManifestUrl);
        }
      }
    } catch (e) {}
  }

  // Poll for the embedded ytInitialPlayerResponse.
  checkEmbeddedResponse();
  pollInterval = setInterval(checkEmbeddedResponse, 500);

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function(input, init) {
      try {
        const url = typeof input === 'string' ? input : (input && input.url);
        if (url && MANIFEST_RE.test(url)) postDetection(url);
      } catch (e) {}
      const p = origFetch.apply(this, arguments);
      try {
        const url = typeof input === 'string' ? input : (input && input.url);
        if (url && url.indexOf('/youtubei/v1/player') !== -1) {
          p.then(function(response) {
            if (response && response.ok) {
              response.clone().json().then(function(data) {
                if (data && data.streamingData) {
                  if (data.streamingData.hlsManifestUrl) {
                    postDetection(data.streamingData.hlsManifestUrl);
                  } else if (data.streamingData.dashManifestUrl) {
                    postDetection(data.streamingData.dashManifestUrl);
                  }
                }
              }).catch(function() {});
            }
          }).catch(function() {});
        }
      } catch (e) {}
      return p;
    };
  }

  if (typeof XMLHttpRequest === 'function') {
    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url) {
      try {
        if (typeof url === 'string' && MANIFEST_RE.test(url)) postDetection(url);
      } catch (e) {}
      try {
        if (typeof url === 'string' && url.indexOf('/youtubei/v1/player') !== -1) {
          this.addEventListener('load', function() {
            try {
              const data = JSON.parse(this.responseText);
              if (data && data.streamingData) {
                if (data.streamingData.hlsManifestUrl) {
                  postDetection(data.streamingData.hlsManifestUrl);
                } else if (data.streamingData.dashManifestUrl) {
                  postDetection(data.streamingData.dashManifestUrl);
                }
              }
            } catch (e) {}
          });
        }
      } catch (e) {}
      return origOpen.apply(this, arguments);
    };
  }
})();
"#;

/// Open the helper browser pointing at `page_url`. The user navigates / logs
/// in / hits play; the injected hook reports the manifest back via
/// [`report_detected_stream`].
///
/// Re-opening while a window already exists closes the previous instance —
/// otherwise repeated "Open Browser" clicks after a failed detection pile up
/// duplicate browsers.
#[tauri::command]
#[specta]
pub async fn open_web_player(app: AppHandle, page_url: String) -> AppResult<()> {
    // Bare-minimum validation: reject empty strings and obviously non-URL
    // input before paying for window construction. A malformed scheme would
    // surface as a Tauri error anyway, but this gives a cleaner message.
    let trimmed = page_url.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("page URL is required".to_string()));
    }
    let parsed: url::Url = trimmed
        .parse()
        .map_err(|e| AppError::Validation(format!("invalid page URL: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::Validation(format!(
            "unsupported scheme '{}': only http/https are allowed",
            parsed.scheme()
        )));
    }

    // Single-instance behaviour — close any existing helper before opening
    // the new one to keep the user's window list clean across retries.
    //
    // `WebviewWindow::close` is fire-and-forget: on macOS the WKWebView
    // teardown happens on the AppKit main loop after this call returns,
    // and on Windows the WebView2 destruction is similarly deferred.
    // `WebviewWindowBuilder` then rejects the duplicate label at construct
    // time. Without a poll-and-wait here a fast double-click on Open
    // Browser surfaces as "a webview with label `web-player` already
    // exists", with no actionable error message in the UI.
    if let Some(existing) = app.get_webview_window(WEB_PLAYER_LABEL) {
        let _ = existing.close();
        let start = std::time::Instant::now();
        const CLOSE_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(800);
        const POLL_INTERVAL: std::time::Duration = std::time::Duration::from_millis(40);
        while app.get_webview_window(WEB_PLAYER_LABEL).is_some() {
            if start.elapsed() > CLOSE_TIMEOUT {
                return Err(AppError::Internal(format!(
                    "previous Web Player window did not release the '{WEB_PLAYER_LABEL}' label within {CLOSE_TIMEOUT:?}; close it manually and retry"
                )));
            }
            tokio::time::sleep(POLL_INTERVAL).await;
        }
    }

    let is_youtube = parsed
        .host_str()
        .map(|h| h.contains("youtube.com") || h.contains("youtu.be"))
        .unwrap_or(false);

    let mut builder = tauri::webview::WebviewWindowBuilder::new(
        &app,
        WEB_PLAYER_LABEL,
        tauri::WebviewUrl::External(parsed),
    )
    .title("Web Player — log in and start playback")
    .inner_size(1024.0, 720.0)
    .center()
    .initialization_script(INIT_SCRIPT);

    if is_youtube {
        builder = builder.user_agent("Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1");
    }

    builder
        .build()
        .map_err(|e| AppError::Internal(format!("failed to open helper browser: {e}")))?;

    Ok(())
}

/// Manually close the helper browser. Called by the dialog when the user
/// hits "Cancel" or clears a previous capture.
#[tauri::command]
#[specta]
pub async fn close_web_player(app: AppHandle) -> AppResult<()> {
    if let Some(win) = app.get_webview_window(WEB_PLAYER_LABEL) {
        win.close()
            .map_err(|e| AppError::Internal(format!("failed to close helper browser: {e}")))?;
    }
    Ok(())
}

/// Invoked from the helper browser's injected script. Re-broadcasts the
/// manifest URL + captured headers to the main window and auto-closes the
/// helper so the user lands back on the dialog without an extra click.
///
/// The URL is run through [`validate_stream_url`] first; a malicious page
/// that forges this call with `file://` or `gopher://` gets a `Validation`
/// error rather than a forwarded event.
#[tauri::command]
#[specta]
pub async fn report_detected_stream(
    app: AppHandle,
    url: String,
    mut headers: HashMap<String, String>,
) -> AppResult<()> {
    validate_stream_url(&url)?;

    // Whatever the page script put in `Cookie` is replaced, never forwarded:
    // it is `document.cookie` of a page we do not control, addressed to a
    // stream URL that same script chose.
    let js_cookie = take_cookie_header(&mut headers);
    if let Some(helper) = app.get_webview_window(WEB_PLAYER_LABEL) {
        let stream_url = url::Url::parse(&url)
            .map_err(|e| AppError::Validation(format!("invalid stream URL: {e}")))?;
        let page_url = helper.url().ok();
        let same_host = page_url
            .as_ref()
            .is_some_and(|page| same_host(page, &stream_url));

        let jar = |target: &url::Url| -> Vec<(String, String)> {
            helper
                .cookies_for_url(target.clone())
                .map(|cookies| {
                    cookies
                        .iter()
                        .map(|c| (c.name().to_string(), c.value().to_string()))
                        .collect()
                })
                .unwrap_or_default()
        };
        let stream_jar = jar(&stream_url);
        let page_jar = match (&page_url, same_host) {
            (Some(page), true) => jar(page),
            _ => Vec::new(),
        };
        if let Some(cookie) =
            scoped_cookie_header(same_host, &stream_jar, &page_jar, js_cookie.as_deref())
        {
            log::info!(
                "Attached {} cookie(s) for the stream host (page on the same host: {same_host})",
                cookie.split("; ").count()
            );
            headers.insert("Cookie".to_string(), cookie);
        }
    }

    let payload = StreamDetectedPayload { url, headers };

    if let Some(main) = app.get_webview_window("main") {
        main.emit(STREAM_DETECTED_EVENT, &payload)
            .map_err(|e| AppError::Internal(format!("failed to emit detection event: {e}")))?;
    }

    // Best-effort close — if the user already closed the window manually we
    // don't want to surface that as an error.
    if let Some(helper) = app.get_webview_window(WEB_PLAYER_LABEL) {
        let _ = helper.close();
    }

    Ok(())
}

/// Remove every `Cookie` header, whatever its case, returning the first value.
fn take_cookie_header(headers: &mut HashMap<String, String>) -> Option<String> {
    let keys: Vec<String> = headers
        .keys()
        .filter(|key| key.eq_ignore_ascii_case("cookie"))
        .cloned()
        .collect();
    keys.into_iter()
        .filter_map(|key| headers.remove(&key))
        .next()
}

fn same_host(a: &url::Url, b: &url::Url) -> bool {
    match (a.host_str(), b.host_str()) {
        (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
        _ => false,
    }
}

/// The `Cookie` header to send with the stream, or `None` for no cookies.
///
/// The stream URL is chosen by the page — by any script on it — so the only
/// cookies that may go with it are those the browser would send to that URL
/// anyway: `stream_jar`, already filtered by the cookie store on host, path,
/// `Secure` and `Domain`. A site that shares its session with its CDN says so
/// with `Domain=`, and those cookies are in `stream_jar`.
///
/// The page's own cookies — its jar, HttpOnly included, and `document.cookie`
/// as the script reported it — join only when the stream is on the page's own
/// host. This used to merge them unconditionally, so a script could name its
/// own server as "the stream" and receive the user's HttpOnly session for the
/// site they were logged into: HttpOnly bypassed, through us.
///
/// Stream cookies win a name clash; the order is otherwise stable.
fn scoped_cookie_header(
    same_host: bool,
    stream_jar: &[(String, String)],
    page_jar: &[(String, String)],
    js_cookie: Option<&str>,
) -> Option<String> {
    let mut pairs: Vec<(String, String)> = Vec::new();
    let mut add = |name: &str, value: &str| {
        let name = name.trim();
        let value = value.trim();
        if name.is_empty() || value.is_empty() || pairs.iter().any(|(n, _)| n == name) {
            return;
        }
        pairs.push((name.to_string(), value.to_string()));
    };
    for (name, value) in stream_jar {
        add(name, value);
    }
    if same_host {
        for (name, value) in page_jar {
            add(name, value);
        }
        for pair in js_cookie.unwrap_or_default().split(';') {
            if let Some((name, value)) = pair.split_once('=') {
                add(name, value);
            }
        }
    }
    (!pairs.is_empty()).then(|| {
        pairs
            .iter()
            .map(|(name, value)| format!("{name}={value}"))
            .collect::<Vec<_>>()
            .join("; ")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jar(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(n, v)| (n.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn a_stream_on_another_host_gets_only_its_own_cookies() {
        let header = scoped_cookie_header(
            false,
            &jar(&[("cdn_token", "c1")]),
            &jar(&[("session", "HTTPONLY-SECRET")]),
            Some("prefs=dark; session=HTTPONLY-SECRET"),
        );
        assert_eq!(header.as_deref(), Some("cdn_token=c1"));
    }

    #[test]
    fn a_stream_on_another_host_with_no_cookies_of_its_own_gets_none() {
        let header = scoped_cookie_header(
            false,
            &[],
            &jar(&[("session", "HTTPONLY-SECRET")]),
            Some("session=HTTPONLY-SECRET"),
        );
        assert_eq!(header, None, "the page's session must not leave its host");
    }

    #[test]
    fn a_stream_on_the_page_host_gets_the_page_session_too() {
        let header = scoped_cookie_header(
            true,
            &jar(&[("path_scoped", "s")]),
            &jar(&[("session", "abc"), ("path_scoped", "page-copy")]),
            Some("prefs=dark; session=abc"),
        );
        assert_eq!(
            header.as_deref(),
            Some("path_scoped=s; session=abc; prefs=dark")
        );
    }

    #[test]
    fn a_page_supplied_cookie_header_is_always_taken_out() {
        let mut headers = HashMap::from([
            ("cookie".to_string(), "session=from-script".to_string()),
            ("User-Agent".to_string(), "UA".to_string()),
        ]);
        assert_eq!(
            take_cookie_header(&mut headers).as_deref(),
            Some("session=from-script")
        );
        assert!(headers.keys().all(|k| !k.eq_ignore_ascii_case("cookie")));
        assert_eq!(headers.get("User-Agent").map(String::as_str), Some("UA"));
    }

    #[test]
    fn hosts_compare_case_insensitively_and_ignore_the_path() {
        let a = url::Url::parse("https://Site.Example/watch?v=1").unwrap();
        let b = url::Url::parse("https://site.example/live/index.m3u8").unwrap();
        let c = url::Url::parse("https://cdn.site.example/live/index.m3u8").unwrap();
        assert!(same_host(&a, &b));
        assert!(!same_host(&a, &c));
    }

    #[test]
    fn init_script_hooks_fetch_and_xhr() {
        // The script must wrap both APIs — modern HLS players overwhelmingly
        // use `fetch`, but a few (notably hls.js on older configs) still use
        // XMLHttpRequest. Missing either leaves the matching subset of sites
        // undetectable.
        assert!(INIT_SCRIPT.contains("window.fetch = function"));
        assert!(INIT_SCRIPT.contains("XMLHttpRequest.prototype.open"));
    }

    #[test]
    fn init_script_filters_to_manifests_only() {
        // Regression guard: the **regex** (not the surrounding JS source —
        // a comment in the script legitimately mentions m4s/ts to explain
        // the omission) must list only the manifest extensions. If a
        // future edit adds `m4s` to the matcher we'd start handing FFmpeg
        // segment URLs, which would race the useful manifest event and
        // produce broken capture sessions.
        let regex_line = INIT_SCRIPT
            .lines()
            .find(|l| l.contains("MANIFEST_RE"))
            .expect("regex declaration");
        assert!(regex_line.contains("(m3u8|mpd)"));
        assert!(!regex_line.contains("m4s"));
        assert!(!regex_line.contains(".ts"));
    }

    #[test]
    fn init_script_invokes_correct_command_name() {
        // The command name is wire-protocol — renaming on the Rust side
        // without updating the script would silently break detection in
        // production while leaving unit tests green.
        assert!(INIT_SCRIPT.contains("'report_detected_stream'"));
    }

    #[test]
    fn init_script_is_idempotent() {
        // Reused webview labels (e.g. user clicks Open Browser twice without
        // closing) reload the script — guarding against double-install
        // prevents fetch from being wrapped twice and reporting each
        // request to the IPC bridge twice.
        assert!(INIT_SCRIPT.contains("__dbpStreamHookInstalled"));
    }

    #[test]
    fn validate_stream_url_accepts_streaming_schemes() {
        // The allowlist must cover everything build_network_input_args
        // knows how to set up — adding a scheme to the matcher without
        // teaching the input-arg builder would let FFmpeg fail with a
        // confusing demuxer error instead of a clean validation message.
        for ok in [
            "https://cdn.example.com/live.m3u8",
            "http://example.com/live.m3u8",
            "rtsp://camera.local/stream",
            "rtsps://camera.local/stream",
            "rtmp://stream.example.com/live",
            "rtmps://stream.example.com/live",
        ] {
            assert!(validate_stream_url(ok).is_ok(), "expected {ok} to validate");
        }
    }

    #[test]
    fn validate_stream_url_rejects_dangerous_schemes() {
        // SECURITY regression guard: every scheme listed here is one
        // FFmpeg's avio layer can open — leaving any of them in the
        // allowlist would turn the Web Player IPC into an SSRF / local
        // file-read primitive callable by any script on the loaded page.
        for bad in [
            "file:///etc/passwd",
            "file://C:/Windows/System32/drivers/etc/hosts",
            "concat:/tmp/a.mp4|/tmp/b.mp4",
            "gopher://internal.svc:25/",
            "ftp://files.example.com/secret",
            "data:text/plain;base64,aGVsbG8=",
            "javascript:alert(1)",
            "pipe:0",
        ] {
            let err = validate_stream_url(bad).unwrap_err();
            assert!(
                matches!(err, AppError::Validation(_)),
                "expected Validation error for {bad}, got {err:?}"
            );
        }
    }

    #[test]
    fn stream_detected_event_name_matches_ts_constant() {
        // Drift guard: src/lib/events.ts exports a TS constant for the
        // same wire-protocol event name. If either side renames its
        // string value without updating the other, the event channel
        // silently breaks in production while every unit test stays
        // green — so this test reads the TS file at test time and
        // asserts the literal still appears verbatim.
        //
        // Tests run from the crate root (src-tauri/), so the relative
        // path traverses up one level.
        let ts_path = "../src/lib/events.ts";
        let ts = std::fs::read_to_string(ts_path)
            .unwrap_or_else(|e| panic!("read {ts_path}: {e} — run tests from src-tauri/"));
        let single_quoted = format!("'{STREAM_DETECTED_EVENT}'");
        let double_quoted = format!("\"{STREAM_DETECTED_EVENT}\"");
        assert!(
            ts.contains(&single_quoted) || ts.contains(&double_quoted),
            "src/lib/events.ts must export a TS constant whose value is the literal `{STREAM_DETECTED_EVENT}` — \
             rename one side without the other and this guard catches it"
        );
    }

    /// The Web Player must hold no `core:` permission at all.
    ///
    /// `core:default` reads like "the baseline every window needs", but it
    /// includes `core:event:default` — `allow-emit` and `allow-emit-to`. The
    /// app's windows coordinate over events (`cross:annotation-changed`,
    /// `cross:project-cleared`, `cross:request-current-project`, …) and the
    /// main window acts on them: reloading annotations, clearing the project,
    /// re-broadcasting state. A script on the remote page holding `allow-emit`
    /// could therefore drive the privileged window without ever calling a
    /// command itself, reaching around the command ACL rather than through it.
    ///
    /// The injected hook uses `invoke` and nothing else, and `invoke` is gated
    /// by the command grant rather than by a `core:` permission — so the right
    /// number of `core:` entries here is zero.
    #[test]
    fn web_player_holds_no_core_permissions() {
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../../capabilities/web_player.json"))
                .expect("web_player.json parses");
        let permissions: Vec<&str> = capability["permissions"]
            .as_array()
            .expect("permissions is an array")
            .iter()
            .map(|value| value.as_str().expect("permission is a string"))
            .collect();

        assert_eq!(
            permissions,
            vec!["web-player-report-stream"],
            "the Web Player runs untrusted remote content; every entry here is \
             something a hostile page can use"
        );
        assert!(
            !permissions.iter().any(|p| p.starts_with("core:")),
            "a `core:` permission on this window hands remote content part of \
             the app's own IPC surface: {permissions:?}"
        );
    }

    /// The capability that gates this window declares `remote.urls`, and the
    /// injected hook only reaches `report_detected_stream` if the page's URL
    /// matches one of those patterns. The user browses anywhere, so the
    /// patterns have to match anywhere — including URLs with paths, ports,
    /// query strings and subdomains. A pattern that silently matched only
    /// bare origins would break stream detection on every real site.
    ///
    /// Tauri parses these with the URLPattern standard and tests them with
    /// `RemoteUrlPattern::test`, which is what this exercises directly.
    #[test]
    fn web_player_remote_patterns_match_the_sites_users_browse_to() {
        use std::str::FromStr;
        use tauri::utils::acl::RemoteUrlPattern;

        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../../capabilities/web_player.json"))
                .expect("web_player.json parses");
        let patterns: Vec<RemoteUrlPattern> = capability["remote"]["urls"]
            .as_array()
            .expect("remote.urls is declared")
            .iter()
            .map(|value| {
                RemoteUrlPattern::from_str(value.as_str().expect("url pattern is a string"))
                    .expect("url pattern parses")
            })
            .collect();

        let matches = |url: &str| {
            let parsed = url::Url::parse(url).expect("test url parses");
            patterns.iter().any(|pattern| pattern.test(&parsed))
        };

        for url in [
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://sport.example.co.uk/live/match/123?token=abc",
            "http://192.168.1.10:8080/stream",
            "https://example.com",
        ] {
            assert!(matches(url), "capture flow would break on {url}");
        }

        // The window is http(s)-only: it is opened with a validated stream or
        // page URL, and nothing else should be able to reach the IPC.
        assert!(!matches("file:///etc/passwd"));
        assert!(!matches("tauri://localhost"));
    }

    #[test]
    fn validate_stream_url_rejects_garbage() {
        // Malformed input should also surface as Validation (not Internal)
        // so the frontend can render the same "bad URL" UX path it uses
        // for the manual Stream URL field.
        for bad in ["", "not a url", "://nohost/path", "http://"] {
            let err = validate_stream_url(bad).unwrap_err();
            assert!(
                matches!(err, AppError::Validation(_)),
                "expected Validation error for {bad:?}, got {err:?}"
            );
        }
    }
}
