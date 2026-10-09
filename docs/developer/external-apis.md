# External APIs and Network Access

Databallpro is a local-first desktop app. It has no backend of its own, no user
accounts and no API tokens. This doc lists the few places it touches the
network and the rules that keep them safe.

## What Talks to the Network

| Path                         | Who makes the request      | Purpose                                                 |
| ---------------------------- | -------------------------- | ------------------------------------------------------- |
| Live capture, network source | FFmpeg, `yt-dlp`           | Read an HLS / stream URL the user supplied              |
| Live preview proxy           | Rust (`reqwest::blocking`) | Relay a remote playlist and its segments to the webview |
| Updater                      | `tauri-plugin-updater`     | `latest.json` from the public releases repository       |
| Opener                       | The user's browser         | Help center and issue links (`src/lib/help-urls.ts`)    |

The webview itself makes **no** outbound requests. The CSP in
`src-tauri/tauri.conf.json` limits `connect-src` and `media-src` to the app,
the asset protocol and `http://127.0.0.1:*`.

```typescript
// ❌ BAD: blocked by the CSP, and bypasses every check below
const res = await fetch('https://example.com/data.json')

// ✅ GOOD: a typed command; Rust makes the request
const result = await commands.myCommand(args)
```

Do not widen the CSP to make a `fetch` work. Add a command.

## The Two Loopback Servers

Video and live preview reach the webview over HTTP on `127.0.0.1`, served by
the app itself: the media server in `commands/video.rs` and the HLS server in
`commands/live/hls_server.rs`. Both are token-gated and share
`src-tauri/src/http.rs` for request parsing, the token check, CORS, Range
replies and the accept loop. A third local server extends `http.rs`; it does
not copy a handler. See [rust-architecture.md](./rust-architecture.md).

## The HLS Proxy

A remote playlist is proxied rather than handed to the webview, because the CSP
forbids the direct request and the upstream usually needs headers the page
carried. `ProxyParams::new` builds **one** `reqwest` client per capture
session; the confinement rules live in that constructor, so a client cannot be
built without them.

| Rule                                               | Why                                                                                                                            |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Fetch only from the session's origin               | The proxy must not become a way to read arbitrary URLs                                                                         |
| Custom redirect policy: same-origin hops only      | `reqwest` follows ten redirects by default; an on-origin playlist could 302 to `169.254.169.254` or a localhost service (SSRF) |
| A refused redirect is answered as an error         | Relaying the 3xx would send the webview off-origin instead                                                                     |
| Idle budget measured in progress, not elapsed time | A slow but live segment download must not be cut; a stalled one must                                                           |
| `Connection: close` on proxied replies             | Keep-alive against the single-purpose server stalls playback                                                                   |

If you add an outbound request in Rust, reuse this client's shape: an explicit
timeout, and a redirect policy you chose rather than the default.

### Sources that bind URLs to a session

Some providers (YouTube live) issue manifest URLs that 403 on every segment
when replayed from another client. Those are resolved with `yt-dlp -g` and fed
straight to FFmpeg, bypassing the proxy. See `commands/live/source.rs`.

## Credentials and Logs

There is no token store because there is nothing to store. What does need care
is what the user pastes:

- **Stream URLs can embed credentials** (`rtsp://user:pass@host`, signed query
  strings). Anything logged goes through `src-tauri/src/utils/redact.rs` —
  `command_for_log` for a whole FFmpeg command line, `redact_url_for_log` and
  `redact_urls_in_text` for strings. Logs are written to disk.
- **Request headers captured from a page are untrusted.** Any key or value
  containing CR or LF is dropped before it becomes a `-headers` /
  `-user_agent` argument (`commands/live/ffmpeg.rs`); a smuggled `\r\n` would
  otherwise inject request lines into FFmpeg's GET.

```rust
// ❌ BAD: the URL, credentials included, lands in the log file
log::info!("starting capture from {url}");

// ✅ GOOD
log::info!("starting capture from {}", redact_url_for_log(&url));
```

## Adding a Real External API

Nothing in the app needs one today. If that changes:

- Make the request in Rust, behind a typed command. Never from the webview.
- Run blocking work through `commands/blocking.rs`.
- Give the client a timeout and an explicit redirect policy.
- Keep the result in the Zustand store that owns the feature. TanStack Query is
  reserved for preferences — see [state-management.md](./state-management.md).
- A secret belongs in the OS keychain, not in `preferences.json` or a project
  directory. Projects are copied between machines.
