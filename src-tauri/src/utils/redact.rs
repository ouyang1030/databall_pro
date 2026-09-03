//! Helpers for sanitising sensitive content before it lands in log files.
//!
//! Logs are written to disk by `tauri-plugin-log` (LogDir target) and on
//! macOS additionally to Console.app. Anything we log there is recoverable
//! by anyone who later gets read access to the log file.

/// Strip `user:pass@` userinfo from any URL embedded in `s` and replace it
/// with `***@` so credentials in RTSP / HTTP / RTMP stream URLs don't get
/// written verbatim to the log file.
///
/// Only matches `scheme://user:pass@host` shapes — leaves bare paths,
/// domains without auth, and non-URL text untouched. The match is
/// deliberately conservative (no full URL parsing) so it's cheap enough
/// to call on every log line that may contain a URL.
pub fn redact_url_userinfo(s: &str) -> String {
    // Pattern: <scheme>://<userinfo>@<rest>
    //   scheme matches [a-z][a-z0-9+.-]* (RFC 3986)
    //   userinfo is anything up to the first `@` that doesn't contain `/`
    //     (so we don't accidentally cross past the host)
    let mut out = String::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        // Look for "://" anchor.
        if let Some(scheme_end) = find_scheme_end(s, i) {
            // Walk back to start of scheme (alpha chars only).
            let scheme_start = scheme_back(s, scheme_end);
            // Append everything before the scheme verbatim.
            out.push_str(&s[i..scheme_start]);
            // Find a userinfo `@` before the next `/` `?` `#` ` ` or end.
            let auth_start = scheme_end + 3; // skip "://"
            let auth_terminator = bytes[auth_start..]
                .iter()
                .position(|&b| matches!(b, b'/' | b'?' | b'#' | b' ' | b'\t' | b'"' | b'\''))
                .map(|p| auth_start + p)
                .unwrap_or(bytes.len());
            let userinfo_at = bytes[auth_start..auth_terminator]
                .iter()
                .position(|&b| b == b'@')
                .map(|p| auth_start + p);
            match userinfo_at {
                Some(at) => {
                    // Emit "<scheme>://***" + remainder starting at `@`.
                    out.push_str(&s[scheme_start..auth_start]);
                    out.push_str("***");
                    out.push_str(&s[at..auth_terminator]);
                    i = auth_terminator;
                }
                None => {
                    // No credentials in this URL — emit verbatim up to terminator.
                    out.push_str(&s[scheme_start..auth_terminator]);
                    i = auth_terminator;
                }
            }
        } else {
            // No more URLs found.
            out.push_str(&s[i..]);
            break;
        }
    }

    out
}

/// Find the byte index of the next `://` at or after `from`. Returns the
/// index of the first `:`.
fn find_scheme_end(s: &str, from: usize) -> Option<usize> {
    s[from..].find("://").map(|p| from + p)
}

/// Walk backward from a `:` to find the start of the scheme (alpha chars
/// followed by `+ - .`).
fn scheme_back(s: &str, colon_at: usize) -> usize {
    let bytes = s.as_bytes();
    let mut start = colon_at;
    while start > 0 {
        let c = bytes[start - 1];
        if c.is_ascii_alphanumeric() || c == b'+' || c == b'-' || c == b'.' {
            start -= 1;
        } else {
            break;
        }
    }
    start
}

/// Arguments whose *value* is a credential or carries one. FFmpeg takes each
/// as `-flag <value>`, so the value is the argument that follows.
const REDACTED_ARG_VALUES: &[&str] = &["-headers", "-cookies", "-http_proxy"];

/// Render a command for the log with its credentials removed.
///
/// `format!("{cmd:?}")` prints every argument verbatim, and the live-capture
/// command's `-headers` argument is the blob the Web Player harvested from
/// the page the user was logged into — session cookies included. Those were
/// landing in `DataballPro.log`, which outlives the session and is what users
/// attach to bug reports. [`redact_url_userinfo`] did not help: it only
/// rewrites `scheme://user:pass@`, and a cookie is neither.
///
/// Two rules, applied per argument:
///   * the value after a flag in [`REDACTED_ARG_VALUES`] becomes `<redacted>`;
///   * a URL keeps its scheme, host and path but loses userinfo and query,
///     because signed CDN URLs carry their authorisation in the query string.
///
/// Everything else — the encoder ladder, sizes, output paths — is left alone,
/// since being able to reconstruct the invocation is the reason this is
/// logged at all.
pub fn command_for_log(command: &std::process::Command) -> String {
    let mut rendered = command.get_program().to_string_lossy().into_owned();
    let mut redact_next = false;

    for arg in command.get_args() {
        let arg = arg.to_string_lossy();
        rendered.push(' ');
        if redact_next {
            rendered.push_str("<redacted>");
            redact_next = false;
            continue;
        }
        if REDACTED_ARG_VALUES.contains(&arg.as_ref()) {
            redact_next = true;
        }
        rendered.push_str(&redact_url_for_log(&arg));
    }

    rendered
}

/// Strip userinfo and the query string from a URL-shaped string, leaving
/// anything that is not a URL untouched.
///
/// Use this for any URL that reaches the log. Two kinds of secret live in a
/// query string here: a CDN's signed parameters, and — for the app's own
/// loopback URLs — the per-session HLS token that gates the local server.
pub fn redact_url_for_log(arg: &str) -> String {
    if !arg.contains("://") {
        return arg.to_string();
    }
    let redacted = redact_url_userinfo(arg);
    match redacted.split_once('?') {
        Some((base, _)) => format!("{base}?<redacted>"),
        None => redacted,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_rtsp_userinfo() {
        let s = "rtsp://admin:hunter2@192.168.1.10/stream";
        assert_eq!(redact_url_userinfo(s), "rtsp://***@192.168.1.10/stream");
    }

    #[test]
    fn redacts_in_command_string() {
        let s = "Starting FFmpeg: ffmpeg -i rtsp://user:pw@cam/stream -c copy out.mp4";
        let redacted = redact_url_userinfo(s);
        assert!(redacted.contains("rtsp://***@cam/stream"));
        assert!(!redacted.contains("user:pw"));
        // Non-URL text unchanged
        assert!(redacted.contains("Starting FFmpeg:"));
        assert!(redacted.contains("out.mp4"));
    }

    #[test]
    fn leaves_url_without_userinfo_alone() {
        let s = "rtsp://192.168.1.10/stream";
        assert_eq!(redact_url_userinfo(s), s);
    }

    #[test]
    fn leaves_non_url_text_alone() {
        let s = "no url here, just text with @ and : in it";
        assert_eq!(redact_url_userinfo(s), s);
    }

    #[test]
    fn redacts_multiple_urls() {
        let s = "src=http://a:b@x/ dst=https://c:d@y/";
        assert_eq!(
            redact_url_userinfo(s),
            "src=http://***@x/ dst=https://***@y/"
        );
    }

    #[test]
    fn handles_url_at_end_of_string() {
        let s = "url is rtsp://u:p@host";
        assert_eq!(redact_url_userinfo(s), "url is rtsp://***@host");
    }

    // ── command_for_log ────────────────────────────────────────────────
    //
    // The regression: the live-capture command was logged with
    // `format!("{cmd:?}")`, which printed the `-headers` blob — the cookies
    // the Web Player harvested from a logged-in page — into the on-disk log
    // at info level.

    fn command(args: &[&str]) -> std::process::Command {
        let mut cmd = std::process::Command::new("ffmpeg");
        cmd.args(args);
        cmd
    }

    #[test]
    fn command_log_drops_the_headers_blob() {
        let cmd = command(&[
            "-headers",
            "Cookie: SID=super-secret-session\r\nAuthorization: Bearer t0ken\r\n",
            "-i",
            "https://stream.example/live.m3u8",
            "out.mp4",
        ]);

        let logged = command_for_log(&cmd);
        assert!(!logged.contains("SID"), "cookie reached the log: {logged}");
        assert!(
            !logged.contains("t0ken"),
            "bearer reached the log: {logged}"
        );
        assert!(logged.contains("-headers <redacted>"));
        // Still reconstructable as an invocation.
        assert!(logged.starts_with("ffmpeg "));
        assert!(logged.contains("-i https://stream.example/live.m3u8"));
        assert!(logged.contains("out.mp4"));
    }

    #[test]
    fn command_log_drops_signed_url_query_strings() {
        // Googlevideo-style URLs carry their authorisation in the query.
        let cmd = command(&[
            "-i",
            "https://rr1.googlevideo.com/videoplayback?sig=SECRET&id=7",
        ]);
        let logged = command_for_log(&cmd);
        assert!(!logged.contains("SECRET"), "{logged}");
        assert!(logged.contains("https://rr1.googlevideo.com/videoplayback?<redacted>"));
    }

    #[test]
    fn command_log_still_redacts_url_userinfo() {
        let cmd = command(&["-i", "rtsp://user:pw@cam/stream", "-c", "copy"]);
        let logged = command_for_log(&cmd);
        assert!(!logged.contains("user:pw"), "{logged}");
        assert!(logged.contains("rtsp://***@cam/stream"));
        assert!(logged.contains("-c copy"));
    }

    #[test]
    fn url_log_redaction_covers_the_session_token() {
        // The app's own loopback URLs carry the per-session HLS token that
        // gates the local server. An earlier review credited "the token is
        // never logged" as a mitigating control for the traversal finding;
        // it was, twice, at info level.
        let logged = redact_url_for_log("http://127.0.0.1:53412/live.m3u8?token=9f2c8ab1");
        assert!(!logged.contains("9f2c8ab1"), "{logged}");
        assert!(logged.starts_with("http://127.0.0.1:53412/live.m3u8?"));

        // Non-URL text and unsigned URLs are left readable.
        assert_eq!(redact_url_for_log("out.mp4"), "out.mp4");
        assert_eq!(
            redact_url_for_log("https://stream.example/live.m3u8"),
            "https://stream.example/live.m3u8"
        );
    }

    #[test]
    fn command_log_redacts_every_sensitive_flag() {
        for flag in REDACTED_ARG_VALUES {
            let cmd = command(&[flag, "secret-value", "-i", "in.mp4"]);
            let logged = command_for_log(&cmd);
            assert!(
                !logged.contains("secret-value"),
                "{flag} value survived: {logged}"
            );
        }
    }
}
