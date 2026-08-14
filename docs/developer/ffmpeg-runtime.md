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
The typed `get_ffmpeg_runtime_info` command exposes source, version, host
architecture, and relevant H.264 encoders for diagnostics. Filters, muxers,
protocols, devices, and input-specific support are left to the real FFmpeg job,
which returns more accurate diagnostics than a duplicated preflight gate.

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
| `commands/live/ffmpeg.rs`     | Input argument construction, stderr draining and first-segment readiness                            | Session ownership, retries or user-visible state                 |
| `commands/live/hls_server.rs` | Token-gated local playlist/segment serving and remote HLS proxying                                  | FFmpeg process lifecycle                                         |
| `commands/live.rs`            | Public Tauri DTOs/commands, managed state, startup/stop/watchdog orchestration and MP4 finalization | Runtime discovery or encoder profile definitions                 |

Within `start_live_capture`, the public command boundary validates the output,
atomically claims the manager state, and guarantees rollback for every error.
The private startup implementation may prepare inputs and launch candidates,
but it must return errors to that boundary instead of performing partial state
resets. Attempt cleanup preserves the stable HLS session identity; startup
rollback releases the entire session.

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
partial MP4 and HLS files, and clears attempt diagnostics. Once ready, the
existing watchdog is authoritative; runtime crashes do not silently switch
encoders mid-recording. Network capture remains stream-copy.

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
