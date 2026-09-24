# FFmpeg Runtime

Databallpro invokes the FFmpeg CLI; it does not link `libav*`. This isolates the
Rust application from FFmpeg ABI changes, but makes the selected executable and
its compiled features an explicit runtime contract.

## Ownership and resolution

Production releases pin FFmpeg 9.0 “Lei” in
`config/ffmpeg-release-policy.json`. It was released on 2026-08-04. The policy
also records the official source URL, source SHA-256, and release-signing key
fingerprint.
Resolution order is:

1. `DATABALLPRO_FFMPEG`, when explicitly set for development or QA.
2. The platform binary bundled in `src-tauri/resources/bin`.
3. Known system locations and finally `PATH`.

At application startup, Rust executes bounded `-version` and `-encoders`
queries. Each query has a five-second timeout and a two-megabyte capture limit.
The resulting immutable runtime snapshot is cached for the process lifetime.
The startup log records source, version, host architecture, and relevant H.264
encoders for diagnostics. Filters, muxers, protocols, devices, and
input-specific support are left to the real FFmpeg job, which returns more
accurate diagnostics than a duplicated preflight gate.

An encoder listed by `-encoders` is only eligible, not proven usable. Hardware,
driver, pixel-format, or session-limit failures are discovered by the actual
job attempt.

## Implementation boundaries

Keep FFmpeg work split by responsibility. A module may consume the output of
the layer above it, but should not reproduce that layer's validation or state.

| Boundary                      | Owns                                                                                                | Does not own                                                     |
| ----------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `commands/ffmpeg_runtime.rs`  | Executable resolution, bounded `-version`/`-encoders` inspection, immutable process snapshot        | Job-specific codecs, filters, retries or output files            |
| `commands/ffmpeg_encoder.rs`  | Ordered encoder candidates and encoder-specific arguments                                           | Process spawning, stderr interpretation or publication lifecycle |
| `commands/live/source.rs`     | Network URL classification and YouTube manifest resolution                                          | Capture-manager state or FFmpeg output topology                  |
| `commands/live/ffmpeg.rs`     | Input argument construction, stderr draining and first-segment readiness                            | Deciding which headers an input may carry (see below)            |
| `commands/live/hls_server.rs` | Token-gated local playlist/segment serving, remote HLS proxying, origin confinement                 | FFmpeg process lifecycle                                         |
| `commands/live.rs`            | Public Tauri DTOs/commands, managed state, startup/stop/watchdog orchestration and MP4 finalization | Runtime discovery or encoder profile definitions                 |

Within `start_live_capture`, the public command boundary validates the output,
atomically claims the manager state, and guarantees rollback for every error.
The private startup implementation may prepare inputs and launch candidates,
but it must return errors to that boundary instead of performing partial state
resets. Attempt cleanup preserves the stable HLS session identity; startup
rollback releases the entire session.

## The live-capture credential boundary

The Web Player flow harvests the browser session that can see the stream —
`User-Agent`, `Referer`, and a `Cookie`. The stream URL is whatever a script on
the page reported, so the `Cookie` is only what the browser itself would send
to that URL: `cookies_for_url(stream_url)` from the webview's native store,
HttpOnly included, already filtered on host, path, `Secure` and `Domain`. The
page's own cookies and its `document.cookie` join only when the stream is on
the page's own host (`scoped_cookie_header` in `commands/web_player.rs`); a
`Cookie` header the page script sent is never forwarded as-is. Merging the
page's jar unconditionally let any script name its own server as "the stream"
and receive the user's HttpOnly session.

Where the harvested credentials may travel from there is a security property,
not a plumbing detail, so it is decided in exactly one place:
`resolve_network_source` in `commands/live.rs`, which returns both the proxy's
parameters and the separate, smaller set FFmpeg is allowed to carry.

**Two HTTP clients, one of which holds credentials.**

| Client                            | Fetches                                              | Carries                                            |
| --------------------------------- | ---------------------------------------------------- | -------------------------------------------------- |
| The local proxy (`hls_server.rs`) | Same-origin playlists, segments, keys, init segments | The full harvest                                   |
| The FFmpeg child process          | Off-origin resources the playlist names              | `User-Agent`, plus `Referer` reduced to its origin |

The same subset applies when FFmpeg opens an `http(s)` input directly, without
the proxy: a DASH `.mpd` is a manifest too, and its `BaseURL` can name any
host. RTSP and RTMP inputs keep the harvest, which their demuxers have no HTTP
header surface to send.

URLs are accepted from one allowlist, `validate_stream_url` in
`commands/live/source.rs`, used by the Web Player, the preview and the
capture: `http(s)`, `rtsp(s)`, `rtmp(s)`. `srt` is not on it — the bundled
FFmpeg is built without libsrt.

Anything URL-shaped that reaches the log or an error message goes through
`utils::redact`: FFmpeg's stderr lines are redacted as they enter the
diagnostic ring, since FFmpeg prints its input URL in full when it cannot open
it.

FFmpeg gets the smaller set because `-headers` / `-referer` / `-user_agent` are
options on the **input**, not on a request: the HLS demuxer applies them to
every resource it fetches for that input, and a playlist can name any host it
likes. This is measured, not assumed — see
`openspec/changes/archive/2026-09-04-confine-hls-session-credentials/evidence/`.

The allowlist is in `ffmpeg_safe_headers`. It is an allowlist rather than a
denylist so that a header added to the harvest later defaults to "credential"
and stays inside the proxy. `Referer` is reduced rather than dropped because
hotlink-protected CDNs check it, while the harvested value is the logged-in
page's full URL — path and query included, which is where a token would sit.
Origin-only is what a browser sends cross-origin by default
(`strict-origin-when-cross-origin`).

**Off-origin resources are not proxied.** The proxy is confined to the session's
origin so that holding the local server's token does not confer the ability to
make it fetch arbitrary hosts — internal services, link-local metadata
endpoints. That confinement is why FFmpeg needs a non-credential subset rather
than nothing at all: something still has to fetch the off-origin half of a
CDN-split stream. A 3xx that reaches the proxy from upstream is refused rather
than relayed, for the same reason: the redirect policy already declined to
follow it, and forwarding the `Location` would just make the player fetch it
instead.

**Every playlist URI is resolved before it is routed.** The rewrite covers the
`URI="…"` attribute of any tag that has one — `EXT-X-KEY`, `EXT-X-MAP`,
`EXT-X-MEDIA`, `EXT-X-I-FRAME-STREAM-INF`, the low-latency tags — not only the
media lines. A relative URI left unresolved is resolved by the player against
the URL the playlist came from, which for a proxied playlist is the local
server, so an unrewritten key or init URI becomes a request to 127.0.0.1 for
something it does not have. AES-128 and fMP4/CMAF streams depend on this.

**Proxied URLs keep the remote extension.** FFmpeg refuses to open a media
segment whose extension is not in `allowed_segment_extensions`
(`extension_picky` is on by default), which is why the endpoints are
`proxy_playlist.m3u8` and `proxy_resource.<ext>`. The whitelist does not apply
to key or init URIs, so an extensionless remote resource gets an extensionless
proxy URL.

## Child-process lifetime

**No FFmpeg child may outlive the app.** It holds the camera, it keeps writing,
and nothing looks for it at the next launch. There are two separate problems
and they need different mechanisms.

### Orderly exit

Covered already, and all three paths send **SIGTERM, never SIGKILL** — FFmpeg
treats SIGTERM like `q` on stdin, so it flushes, writes the trailing `moov`
atom and runs the `+faststart` pass. SIGKILL leaves an unplayable MP4:

| Path                                   | Where                                                                              |
| -------------------------------------- | ---------------------------------------------------------------------------------- |
| Window close / project close           | `force_stop`, `stop_capture_session`                                               |
| `RunEvent::ExitRequested`              | `lib.rs`                                                                           |
| Cmd+Q on macOS (skips `ExitRequested`) | the vendored tao `applicationWillTerminate` hook, plus the `libc::atexit` fallback |

### The host dies without running any of that

A segfault, an abort or a Windows task kill runs no shutdown path at all, and
the child is re-parented to launchd / init. Each platform gets what it has:

| Platform | Mechanism                                                                                                                                                                                                                                                      |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux    | `PR_SET_PDEATHSIG` = `SIGTERM` in `pre_exec` (`utils::process::tie_to_host`)                                                                                                                                                                                   |
| Windows  | each long-running child (capture, preview, proxy, frame index) joins a kill-on-close Job Object after spawn (`utils::process::tie_child_to_host`); the host never joins it, or the updater's installer and anything the opener launches would die with the app |
| macOS    | **no kernel equivalent** — PIDs are recorded to `<app data>/live-ffmpeg.pids` while children run, and `sweep_orphaned_ffmpeg` signals the survivors at the next launch                                                                                         |

The macOS sweep checks that a recorded PID is _still an ffmpeg process_ before
signalling it. PIDs are recycled, and a record written before a crash hours ago
may name something else entirely by now.

### Rules for new code

- **Every** `Command` that spawns FFmpeg calls `utils::process::tie_to_host`
  (or `tie_to_host_tokio`). Not just live capture: a background proxy encode
  that survives a crash burns a core writing a file nothing will ever publish.
  That was a real defect — `generate_proxy` and `build_frame_index` had no
  lifecycle registration at all.
- Tokio-spawned children also set `kill_on_drop(true)`, so dropping the future
  (clip switch, cancellation) stops the process.
- A long job that writes to a temp name must have a sweep for the partials an
  interruption leaves behind; see `proxy::sweep_proxy_temp_files`.
- A stop that arrives **while a start is still in flight** must cancel it. The
  live manager has `startup_cancelled` for this; a start that ignored it kept
  the camera and wrote into a closed project.

## Encoder selection

Candidate order is platform-specific and always ends in `libx264`:

| Platform | Candidate order                                |
| -------- | ---------------------------------------------- |
| macOS    | VideoToolbox → libx264                         |
| Windows  | NVENC → AMF → QSV → Media Foundation → libx264 |
| Linux    | NVENC → QSV → libx264                          |

VAAPI is intentionally excluded until device selection, frame upload, and
quality/performance have been validated. Proxy, exact trim, Burn-in, and Pitch
Animation use job-specific quality profiles. Pitch Animation can replay its
already-materialized PNG sequence, so each failed candidate is removed and the
next candidate restarts from frame zero. Its output is atomically published
only after FFmpeg succeeds and creates a non-empty file.

Burn-in has a different retry boundary. Its Canvas PNGs are produced and
acknowledged one at a time and are not retained. The first real overlay PNG is
therefore used in a bounded encoder-initialization attempt before the formal
stream begins. VideoToolbox/NVENC/QSV are tried when advertised, with
`libx264` last. The selected encoder is then fixed: a mid-stream failure is
reported and cleaned up rather than pretending already-released frames can be
replayed. Freeze/hold intermediate segments remain uniform `libx264`; hardware
selection applies only to the final software-overlay pass.

Local live capture preserves the single-encode tee topology. A candidate is
accepted only after the first complete one-second HLS segment is ready. Before
retrying, Databallpro kills and reaps FFmpeg, releases the camera, deletes the
attempt's own partial MP4 and HLS files, and clears attempt diagnostics. The
MP4 an attempt writes is always one it created: the recording path is claimed
empty before FFmpeg starts, and FFmpeg runs with `-n`, so an attempt can never
truncate or delete an earlier recording. Once ready, the existing watchdog is
authoritative; runtime crashes do not silently switch encoders mid-recording.
Network capture remains stream-copy.

**Reconnects record segments.** When FFmpeg exits unexpectedly, the watchdog
first repairs the file (removes a keyframe-less stub, or remuxes after a
crash) and only then emits `live-capture-interrupted`; a clean exit — the
source ended — emits `live-capture-ended` instead, which the frontend answers
by stopping, not reconnecting. A reconnect names the session's current
recording path; the backend recognises it and records the next segment,
`<stem>_partN.mp4`, preferring the session's encoder. Stopping joins the
segments into the first path with the concat demuxer and stream copy, so the
project's `videoPath` holds the whole session. If the join fails, the segments
are kept as recorded. `force_stop` (app exit, project open) does not join —
it runs inside a shutdown budget — and leaves the segments beside the first.

Stopping tears the session down completely: the HLS server, its scratch dir
and the proxy's harvested credentials. Scratch dirs a crashed run left behind
(`dbp_live_*` in the temp dir, older than a day) are removed at startup; on
Unix they are created `0700`.

Linux device capture adds a PulseAudio input only when the FFmpeg in use lists
one (`ffmpeg -devices`). The bundled FFmpeg does not, so Linux device
recordings from the bundled binary are video-only. Windows device discovery
parses both `-list_devices` formats: FFmpeg 4's section headers and FFmpeg 5+'s
per-device `(video)` / `(audio)` suffixes.

All live profiles preserve even dimensions, square pixels, yuv420p, 30 fps,
one-second GOP/forced keyframes, and bounded bitrate so HLS remains independently
decodable in the WebView.

## Release verification

Use an explicit path; the command never downloads or installs software:

```bash
npm run verify:ffmpeg -- --path /absolute/path/to/ffmpeg
```

The reusable `.github/workflows/build-ffmpeg.yml` workflow builds on native
macOS arm64, Windows x64 and Linux x64 runners using
`scripts/build-ffmpeg-release.sh`. It verifies the official FFmpeg signature,
all pinned source hashes, binary architecture, dynamic dependencies, macOS
deployment compatibility and baseline capabilities. The release-signing key is
vendored as `config/ffmpeg-devel.asc` and its fingerprint is asserted against
the policy before the signature is checked; downloading the key from the host
that also serves the signature would add no trust. Each artifact contains the
executable and license notices. The release workflow directly inspects the
downloaded executable again before resource installation.

Linux statically links the pinned OpenSSL LTS source for HTTPS; macOS uses
SecureTransport and Windows uses Schannel. x264 is statically linked on every
host. Linux and Windows also statically link the pinned zlib source, because a
distribution `libz.so.1` or an MSYS2 `zlib1.dll` would leave a non-system
runtime dependency; macOS keeps the zlib shipped in `/usr/lib`. Only Apple/Windows system libraries and the allowlisted Linux C runtime
may remain dynamic. CI runs the frontend and native/media suites with
`DATABALLPRO_FFMPEG` pointing at the newly built artifact.

The public application release remains a draft until the exact FFmpeg and x264
archives, FFmpeg signature/public key, Linux OpenSSL archive and third-party
notice are attached. The macOS job signs and verifies the embedded FFmpeg
binary first, and then lets Tauri sign and notarize the containing application.

For compatibility QA, set `DATABALLPRO_FFMPEG` before launching tests or the
app. FFmpeg 8.1.2 remains a rollback-compatibility target, while 9.0 is the
production release target. Hardware telestration encoding keeps the existing
software Canvas/PNG `overlay` graph; it does not imply hardware decode or
zero-copy composition. ProRes RAW, HDR/10-bit colour management, and GPU
overlay graphs remain separate product changes.

The current reproducible artifact enables VideoToolbox on macOS. NVENC/QSV
code paths on Windows/Linux stay dormant unless the exact bundled binary
advertises them. Production enablement additionally requires pinned build
dependencies, license/source updates, and real matching GPU validation; a
hosted runner without that GPU is not runtime acceptance evidence.

## Compatibility matrix

| Host        | FFmpeg             | Release inspection | Native/media suite | Real-device live       |
| ----------- | ------------------ | ------------------ | ------------------ | ---------------------- |
| macOS arm64 | 9.0 CI static-x264 | Passed             | Passed             | App bundle pending     |
| Windows x64 | 9.0 CI static-x264 | Automated          | Automated          | Requires device matrix |
| Linux x64   | 9.0 CI static-x264 | Automated          | Automated          | Requires device matrix |

The macOS arm64 release-recipe validation on 2026-08-10 used the signed
official FFmpeg 9.0 source and the pinned x264 commit recorded in the release
policy. The isolated build enabled GPL/libx264, zlib/PNG, VideoToolbox,
AudioToolbox, and SecureTransport; it had no Homebrew or other third-party
dynamic dependency and targeted macOS 13.0.

Both explicit runtime runs passed 1,012 frontend tests (one skipped), 358 Rust
library tests (ten licensed-sample tests ignored), and all available Rust
integration tests. The FFmpeg-dependent tests covered exact trim, CFR/VFR frame
indexing, image2pipe burn-in, and MP4 frame-count behavior. Native inference
tests requiring bundled ONNX weights and a real test clip remain ignored.
The release recipe is encoded in CI; promotion requires all three native
artifacts, application signing/notarization, and corresponding-source upload.

On 2026-08-12, macOS arm64 development QA used Homebrew FFmpeg 9.0 with an
OsmoAction5pro camera. The real job selected `h264_videotoolbox`, produced its
first complete HLS segment in about two seconds, recorded 1080p30 H.264 plus
48 kHz AAC for 130 seconds, and finalized a moov-at-front MP4 that decoded to
the end without errors. A deterministic QA wrapper then failed only the
VideoToolbox job; Databallpro released that attempt and successfully started
the same capture through the terminal `libx264` candidate. The wrapper was not
added to the repository. This proves runtime behavior, not application-bundle
resource ownership or signing. Abnormal child-process exit/reconnect remains
the outstanding macOS device test.

macOS x64 is intentionally outside the release matrix. The release workflow
targets `aarch64-apple-darwin` only because the selected `ort` prebuilt ONNX
Runtime no longer supplies `x86_64-apple-darwin`; Node.js builds the React/Vite
frontend and does not determine or ship as the Tauri application's CPU runtime.
