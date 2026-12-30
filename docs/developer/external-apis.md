# Network Access

DataballPro has no server, no accounts and no API keys. These parts use the network:

| What                  | Who sends the request  | For                                                                    |
| --------------------- | ---------------------- | ---------------------------------------------------------------------- |
| Live capture          | FFmpeg, `yt-dlp`       | A stream the user entered                                              |
| Proxy for HLS streams | Rust (`reqwest`)       | The playlist and parts of a remote HLS stream, for capture and preview |
| Web Player            | A window of the app    | Opens the page the user entered and finds its stream                   |
| Updates               | `tauri-plugin-updater` | `latest.json` in the public releases repository                        |
| Links                 | The user's browser     | Help centre and issues (`src/lib/help-urls.ts`)                        |

The app's own windows send nothing. The content security policy in
`src-tauri/tauri.conf.json` limits them to the app, its files and `http://127.0.0.1:*`. Do
not widen it for a `fetch`; add a [command](./tauri-commands.md) and let Rust send the
request.

## Local servers

Video and live preview reach the windows over HTTP on `127.0.0.1`, from
`commands/video.rs` and `commands/live/hls_server.rs`. Both need a token and share
`src-tauri/src/http.rs`. Extend that file instead of writing a third server.

## The HLS proxy

FFmpeg reads a remote HLS playlist through a proxy in the app, because the stream often needs
the headers of the page it was found on. The proxy sends those headers; FFmpeg gets only the
`User-Agent` and the origin of the `Referer`. Why is in
[ffmpeg-runtime.md](./ffmpeg-runtime.md#who-may-hold-the-users-session).

`ProxyParams::new` builds the client, one for each capture, with these rules:

| Rule                                               | Reason                                                        |
| -------------------------------------------------- | ------------------------------------------------------------- |
| Fetch only from the origin of the stream           | The proxy must not read any address it is given               |
| Follow redirects only on that origin               | A playlist could point to a service inside the user's network |
| Answer other redirects with an error               | Passing them on would send the player there instead           |
| End a request when nothing arrives, not by its age | A slow download is fine, a stalled one is not                 |
| `Connection: close`                                | Playback stalls otherwise                                     |

A new request from Rust needs the same: a timeout, and a rule for redirects that you chose.

YouTube ties the addresses of a live stream to the player that asked for them. Those streams
are resolved with `yt-dlp` and go to FFmpeg without the proxy (`commands/live/source.rs`).

## What the user pastes

- **Addresses can contain passwords** (`rtsp://user:pass@host`, signed links). Pass them
  through `utils::redact` before you log them. See
  [logging.md](./logging.md#what-must-not-be-in-the-log).
- **Headers from a page are untrusted.** One with a line break is dropped, because it could add lines to FFmpeg's request (`commands/live/ffmpeg.rs`).

## If the app ever needs a web service

Send the request from Rust, in a command that uses `commands::blocking`. Keep the result in
the store of the feature. A key belongs in the system's keychain, not in `preferences.json`
or a project, which people copy.
