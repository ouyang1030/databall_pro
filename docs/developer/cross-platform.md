# Cross-Platform Development

Databallpro ships on macOS, Windows and Linux. This doc covers where the three
diverge and where the code that hides the difference lives.

## Overview

| Platform | Window chrome                                | Window controls                        | Release artifact       |
| -------- | -------------------------------------------- | -------------------------------------- | ---------------------- |
| macOS    | Native decorations, `titleBarStyle: Overlay` | Native traffic lights over `AppHeader` | `.dmg`, `aarch64` only |
| Windows  | Decorations switched off at runtime          | `WindowsWindowControls` in `AppHeader` | `.msi` and NSIS `.exe` |
| Linux    | Native decorations                           | Native                                 | `.AppImage`            |

- macOS is the primary development target.
- Keyboard shortcuts use the `mod+` prefix (Cmd on macOS, Ctrl elsewhere).
- The release targets are dictated by the ONNX Runtime prebuilt libraries: no
  `x86_64` macOS build exists, and Linux needs glibc 2.38, hence
  `ubuntu-24.04` in CI. See [releases.md](./releases.md).

## Platform Detection

### Frontend

`src/hooks/use-platform.ts` wraps `@tauri-apps/plugin-os` and caches the result:

```typescript
import { usePlatform, getPlatform } from '@/hooks/use-platform'

const platform = usePlatform() // in components
const platform = getPlatform() // in callbacks and non-React code
```

`useIsMacOS` / `useIsWindows` / `useIsLinux` exist for single checks. An
unsupported platform throws rather than falling back to a guess.

### Rust

Use conditional compilation. There is no runtime platform helper module:

```rust
// ✅ GOOD: the other platforms do not compile this at all
#[cfg(target_os = "macos")]
fn macos_only() {}

// ❌ BAD: there is no `utils::platform` — do not add runtime checks for
// something the compiler can decide
if platform::is_macos() {}
```

Keep the `#[cfg]` inside a shared helper so call sites stay platform-free. The
helpers in `src-tauri/src/utils/` are written that way: `hide_console` is a
no-op off Windows, `tie_child_to_host` is a no-op off Windows, and callers
invoke them unconditionally.

## Window Chrome

There is one window configuration, in `src-tauri/tauri.conf.json`. The
`tauri.{macos,windows,linux}.conf.json` files exist but are empty — platform
differences are applied in code, not by config merge.

| Platform | What happens                                                                                              | Where                                     |
| -------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| macOS    | `decorations: true` + `titleBarStyle: Overlay` + `hiddenTitle`: native traffic lights and rounded corners | `tauri.conf.json`, `recreate_main_window` |
| Windows  | `set_decorations(false)` on the main window during setup, and on a recreated one                          | `src-tauri/src/lib.rs`                    |
| Linux    | Config applies unchanged                                                                                  | —                                         |

`AppHeader` (`src/components/layout/AppHeader.tsx`) is the title bar on every
platform and branches on `usePlatform()`:

- **macOS** reserves a 72 px spacer on the leading edge for the traffic lights.
- **Windows** renders `WindowsWindowControls` on the trailing edge.
- **Linux** renders neither; the native decorations carry the controls.

If you change `decorations` in the config, change both Windows call sites in
`lib.rs` with it: the config value is what macOS needs, and Windows overrides
it.

### Drag regions

`data-tauri-drag-region` marks the draggable header. `src/App.css` adds
`app-region: drag` for it (Windows needs that for touch and pen input) and
`no-drag` for buttons, links and inputs inside. Give any new interactive
element in the header the `no-drag` class if it is not one of those tags.

### Menus on secondary windows

On Windows a new window inherits the app menu as a menu bar. The Code Window
and Telestration windows clear it with an empty `setAsWindowMenu` in
`src/App.tsx`. A new secondary window needs the same treatment. macOS has one
app-wide menu, so nothing is needed there. See [menus.md](./menus.md).

### Runtime-created windows and drag-and-drop

A `WebviewWindow` created at runtime defaults to `dragDropEnabled: true`, which
makes macOS intercept in-page HTML5 drag-and-drop. A window that needs in-page
dragging must pass `dragDropEnabled: false` explicitly.

## Window Close and App Exit

The platforms need different shutdown paths, and getting it wrong costs a live
recording or leaves a zombie process.

| Platform        | Main window closed                                                                                                    |
| --------------- | --------------------------------------------------------------------------------------------------------------------- |
| macOS           | Stops the live recording synchronously (`force_stop`). Does **not** call `app.exit`.                                  |
| Windows / Linux | Calls `app.exit(0)`, otherwise a hidden window keeps the process alive and the next launch reuses it with a blank UI. |

`app.exit` from the macOS close path raises an Objective-C exception, which is
why the two branches differ. Cmd+Q on macOS does not deliver
`RunEvent::ExitRequested`; the `libc::atexit` hook and the vendored `tao` cover
that path. See [ffmpeg-runtime.md](./ffmpeg-runtime.md) for the full
child-process story.

## Child Processes

Every FFmpeg / yt-dlp spawn goes through `src-tauri/src/utils/process.rs`:

| Helper              | Windows                                         | Linux                             | macOS                                           |
| ------------------- | ----------------------------------------------- | --------------------------------- | ----------------------------------------------- |
| `hide_console`      | `CREATE_NO_WINDOW`                              | no-op                             | no-op                                           |
| `tie_to_host`       | hides the console                               | `PR_SET_PDEATHSIG` with `SIGTERM` | none available — startup sweep of recorded PIDs |
| `tie_child_to_host` | assigns the child to a kill-on-close Job Object | no-op                             | no-op                                           |

Call `tie_to_host` on every FFmpeg command, and additionally
`tie_child_to_host` on a long-running child after it is spawned. The host
process itself must never join the job: the updater's installer would inherit
it and die with the app.

## Paths

- **Validate, don't normalize.** Paths from the webview go through
  `utils::path::validate_path` (existing file) or `validate_parent_path` (file
  about to be created). They are passed back as the OS gave them.
- **The webview builds paths with the platform separator** where it must
  compose one (`NewProjectDialog`, `NewLiveProjectDialog`). Do not
  `split('/')` a path that came from Rust.
- **Free space**: `utils::disk::available_bytes` has a real implementation on
  both Unix (`statvfs`) and Windows (`GetDiskFreeSpaceExW`).
- **Atomic replace**: `std::fs::rename` replaces an existing file on all three
  platforms, so `utils::fs` needs no platform branch. See
  [data-persistence.md](./data-persistence.md).

## Other Platform Seams

| Area                   | Difference                                                           | Where                                        |
| ---------------------- | -------------------------------------------------------------------- | -------------------------------------------- |
| Capture devices        | `avfoundation` / `dshow` / `/dev/video*`                             | `commands/live/devices.rs`, `live/ffmpeg.rs` |
| Hardware encoders      | Probed per platform, with a software fallback                        | `commands/ffmpeg_encoder.rs`                 |
| Inference backend      | Execution provider chosen per platform                               | `inference/backend.rs`                       |
| NSPanel plugin         | macOS only                                                           | `lib.rs`                                     |
| Fullscreen accelerator | `Cmd+Ctrl+F` on macOS, `F11` elsewhere                               | `src/lib/menu.ts`                            |
| Windows test binaries  | Need the comctl32 v6 manifest, supplied through a `.drectve` section | `lib.rs`                                     |

## Building

```bash
npm run tauri:dev               # current platform, unoptimized Rust
npm run tauri dev -- --release  # when inference speed matters
npm run tauri:build
```

Builds are not cross-compiled; CI builds each platform on its own runner
(`.github/workflows/release.yml`):

| Platform | Runner           | Bundles                |
| -------- | ---------------- | ---------------------- |
| macOS    | `macos-15`       | `aarch64-apple-darwin` |
| Windows  | `windows-latest` | `msi`, `nsis`          |
| Linux    | `ubuntu-24.04`   | `appimage`             |

Linux builds need the WebKitGTK toolchain:

```bash
sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf
```

## Files Reference

| File                                                | Purpose                                      |
| --------------------------------------------------- | -------------------------------------------- |
| `src/hooks/use-platform.ts`                         | Platform detection                           |
| `src/components/layout/AppHeader.tsx`               | Title bar on every platform                  |
| `src/components/titlebar/WindowsWindowControls.tsx` | Windows minimize / maximize / close          |
| `src-tauri/src/lib.rs`                              | Window creation, decorations, close and exit |
| `src-tauri/src/utils/process.rs`                    | Console hiding, child lifetime               |
| `src-tauri/src/utils/disk.rs`                       | Free-space check                             |
| `src-tauri/tauri.conf.json`                         | The one window configuration                 |
