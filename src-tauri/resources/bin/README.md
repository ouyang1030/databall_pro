# Bundled binaries

Drop a **statically-linked** `ffmpeg` here to make the app self-contained
(no system ffmpeg required):

- macOS / Linux: `ffmpeg`
- Windows: `ffmpeg.exe`

The binary is **git-ignored** (like the ONNX models in `../models/`) — it's a
per-platform release artifact distributed separately and dropped in at build
time, not committed. This `README.md` keeps the directory present so
`tauri.conf.json`'s `bundle.resources` glob resolves during a build without the
binary.

## It MUST be a static build

A dynamically-linked ffmpeg (e.g. Homebrew's) links `libvpx` / `libx264` /
… `.dylib`s and **breaks** the moment one of those is upgraded out from under
it (`dyld: Library not loaded: …libvpx.11.dylib`). A static build carries its
codecs inside the binary and cannot break that way. Sources:

- macOS arm64: a static build (e.g. martin-riedl.de, osxexperts.net)
- Linux: John Van Sickle static builds
- Windows: gyan.dev / BtbN static builds

## Licensing

Static ffmpeg built with libx264/libx265 is **GPL**. The app uses libx264 for
proxy + burn-in encoding, so the bundled build will be GPL — the same licensing
posture as the (GPL-trained) ONNX weights. If GPL is undesirable, build an LGPL
ffmpeg and switch encoding to a platform-native encoder (VideoToolbox on macOS).

## Runtime behavior

`commands::video::init_bundled_ffmpeg` resolves this at startup and runs
`ffmpeg -version` to verify it launches. If it's absent or broken, the app
transparently falls back to the system ffmpeg search. On macOS/Linux the
dropped-in binary must be executable (`chmod +x ffmpeg`).
