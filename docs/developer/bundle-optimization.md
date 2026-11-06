# Bundle Optimization

Measure installer downloads separately from installed files. Frontend output,
native code, ONNX models and FFmpeg contribute differently to compressed
installer size; do not add their uncompressed sizes to estimate a download.

## Current build settings

`src-tauri/Cargo.toml` uses:

```toml
[profile.release]
codegen-units = 1
lto = "thin"
opt-level = "s"
strip = "symbols"
```

There is no `panic = "abort"` override. Changing panic behavior or optimization
levels requires separate correctness and performance measurements.

`removeUnusedCommands` is enabled in `src-tauri/tauri.conf.json`. Tauri uses
plugin permissions to prune commands; this is not an automatic scan removing
every first-party command that the frontend does not call.

FFmpeg release builds already disable debug information, documentation,
ffplay and ffprobe, and strip the executable. The Python inference sidecar
has been replaced by native Rust/ONNX Runtime inference. Preserve the existing
hardware execution providers, CPU fallback and media capabilities.

## Release resource allowlists

Use `npm run tauri:build` on the native release platform. The script and release
workflow select `src-tauri/bundle-resources/{macos,windows,linux}.json`.
These configs replace the base resource-directory list with exact files:

- The two model weights and their model cards.
- The platform's FFmpeg executable.
- FFmpeg, x264 and third-party notices; zlib on Windows/Linux and OpenSSL on Linux.

Missing files fail the release build. Conversion scripts, caches, backup
models and other-platform executables are excluded. The base config still
accepts optional resource directories for development and CI without the
large release payloads. See [Releases](./releases.md) for preparation.

The original logo artwork lives in `assets/branding/`, outside Vite's copied
`public/` directory. Tauri's application icons remain in `src-tauri/icons/`.
Do not put unused source artwork back in `public/`.

## Installer selection

Windows publishes both NSIS EXE and MSI. Recommend `x64-setup.exe` for ordinary
downloads and retain MSI for managed deployment. NSIS already defaults to
LZMA compression. Choosing EXE changes download size, not installed app size.

## Measuring changes

```bash
npm run build
du -sh dist/

# Requires release models, the verified FFmpeg binary and its license notices.
npm run tauri:build
```

Compare the same source revision, model SHA-256 values, target and toolchain.
Record each installer's bytes and the unpacked file inventory. Exclude Cargo
and npm caches, intermediate libraries and separate release source archives.

After non-trivial changes, run `npm run check:all` and `npm run test:all`.
For native or model changes, also compare cold start, first/warm inference,
CPU fallback, video playback/export, live capture and database analysis on
the same hardware. Only adopt candidates without functional or performance
regressions. Code splitting alone does not establish an installer-size saving.
