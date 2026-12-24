# Bundled FFmpeg runtime

Drop a self-contained `ffmpeg` here, with every non-system codec dependency
statically linked, so no system FFmpeg installation is required:

- macOS / Linux: `ffmpeg`
- Windows: `ffmpeg.exe`

The binary is **git-ignored** (like the ONNX models in `../models/`). It is a
per-platform release artifact, not source-controlled application code. The
production policy in `config/ffmpeg-release-policy.json` pins FFmpeg **9.0 “Lei”**
for `darwin-arm64`, `win32-x64`, and `linux-x64`. Databallpro does not publish
`darwin-x64` because the selected `ort` prebuilt runtime no longer supports that
Rust target; Node.js availability does not change the native application target.

## CI release handoff

FFmpeg 9.0 was released on 2026-08-04. The policy records the official source
URL, source SHA-256, and FFmpeg release-signing key fingerprint. These values
authenticate the downloaded source baseline.

`.github/workflows/build-ffmpeg.yml` builds all three artifacts from the sources
that the policy pins, runs the release verifier and native/media tests, and
uploads each binary with its license notices. `release.yml` downloads those
GitHub Actions artifacts, directly reinspects the executable, then installs it
here before the Tauri build:

```bash
npm run verify:ffmpeg -- --path /absolute/path/to/ffmpeg
npm run install:ffmpeg-artifact -- \
  --artifact /absolute/path/to/artifact \
  --destination src-tauri/resources/bin
```

Release builds use the explicit per-platform resource lists in
`src-tauri/bundle-resources/`. Only the matching executable and its license
notices are shipped; this README, spare binaries and other files here are not.
Use `npm run tauri:build` for local installer builds so the same list is applied.

On Windows, use `ffmpeg.exe`. The verifier is read-only. It rejects a wrong
version, binary architecture, incompatible macOS deployment target, non-system
dynamic dependency, missing baseline encoder/decoder/filter/muxer/protocol, or
missing hardware encoder of that system.
Run it independently for every release host; a result from one architecture is
not evidence for another.

## Third-party codec dependencies MUST be static

A dynamically-linked FFmpeg (e.g. Homebrew's) links `libvpx` / `libx264` /
… `.dylib`s and **breaks** the moment one of those is upgraded out from under
it (`dyld: Library not loaded: …libvpx.11.dylib`). A release build carries its
third-party codecs inside the binary and cannot break that way. Normal macOS
system frameworks and `/usr/lib` dependencies are allowed; Homebrew paths are
not.

The release workflow does not consume third-party precompiled FFmpeg packages.
It runs `scripts/build-ffmpeg-release.sh` on native macOS arm64, Windows x64 and
Linux x64 runners. The dependency audit allows Apple/Windows system libraries
and the Linux C runtime only; nothing that the policy pins may appear as a dynamic
dependency.

## Licensing

The CI build enables GPLv3 and static x264. License files and the human-readable
third-party notice are bundled next to the runtime. The release stays draft
until the exact source archives of FFmpeg and everything built into it, the
signature and the signing key have been uploaded to the public release. The source
URLs and hashes live in `config/ffmpeg-release-policy.json`.

## Runtime behavior

Startup resolves `DATABALLPRO_FFMPEG` first, then this bundled resource, then a
known system installation/PATH. It inspects version and the encoder inventory
once and caches the immutable result. Proxy, exact trim, and both exports choose
advertised hardware encoders from that inventory (local live capture only
VideoToolbox), always retain a `libx264` attempt, and let the real job expose
codec, driver, filter, muxer, and device failures. Pitch Animation retries candidates from its persisted PNG
sequence. Burn-in uses its first real PNG to select the final encoder, then
keeps that encoder for the one-pass stream; it does not cache hours of frames
to manufacture a mid-stream retry.

`DATABALLPRO_FFMPEG` is a QA/developer override and must point directly at a
runnable executable. On macOS/Linux the dropped-in binary must be executable
(`chmod +x ffmpeg`). See `docs/developer/ffmpeg-runtime.md` for the runtime and
fallback contracts.
