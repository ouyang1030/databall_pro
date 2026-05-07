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
}
