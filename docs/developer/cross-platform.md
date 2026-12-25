# Cross-Platform Development

| System  | Title bar                                                                        | Installer                  |
| ------- | -------------------------------------------------------------------------------- | -------------------------- |
| macOS   | The system's buttons over `AppHeader` (`titleBarStyle: Overlay`)                 | `.dmg`, Apple Silicon only |
| Windows | Our own menu and buttons (`WindowsMenu`, `WindowsWindowControls`) in `AppHeader` | `.msi` and `.exe`          |
| Linux   | The system's                                                                     | `.AppImage`                |

macOS is the main system for development. Which installers there are depends on the ONNX
Runtime library: it has no version for Intel Macs, and on Linux it needs glibc 2.38.

## Which system it is

```typescript
import { usePlatform, getPlatform } from '@/hooks/use-platform'

const platform = usePlatform() // in a component
const current = getPlatform() // elsewhere
```

In Rust, use `#[cfg(target_os = "…")]`, inside a helper that all systems can call. The
functions in `src-tauri/src/utils/` work that way: `hide_console` does nothing outside
Windows.

Shortcuts accept `Cmd` and `Ctrl` (`e.metaKey || e.ctrlKey`); menus use `CmdOrCtrl+`.

## Windows of the app

`src-tauri/tauri.conf.json` describes the main window for all systems. It has a native title
bar, which macOS needs; `lib.rs` switches it off on Windows, in the setup and in
`recreate_main_window`. Change both together.

- **Header.** Buttons, links and fields in the header can be clicked. Give any other control
  the class `no-drag`, or it moves the window.
- **Menu bar on Windows and Linux.** A new window takes over the app's menu and has to
  [remove it](./menus.md#on-windows-and-linux).
- **Dragging on macOS.** A window created at runtime catches drag and drop, and dragging
  inside the page stops working. Pass `dragDropEnabled: false` if the window needs it.

## Closing and quitting

| System         | Closing the main window                                                                                                          |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| macOS          | Ends capture, preview, AI tracking and burn-in. The app ends with its last window. It must **not** call `app.exit`: that crashes |
| Windows, Linux | Quits with `app.exit(0)`. Otherwise another window keeps the app alive, and the next start shows a white window                  |

The window first saves what is waiting, so all this happens when it is destroyed and not
when closing is requested. How FFmpeg ends is in
[ffmpeg-runtime.md](./ffmpeg-runtime.md#ending-ffmpeg), also for `Cmd + Q`.

## Child processes

Start every program through `src-tauri/src/utils/process.rs`:

| Function       | Windows                                      | Linux                                                 | macOS          |
| -------------- | -------------------------------------------- | ----------------------------------------------------- | -------------- |
| `hide_console` | Opens no console window                      | Nothing                                               | Nothing        |
| `tie_to_host`  | The same                                     | Ends the program when the thread that started it ends | Nothing        |
| `spawn_tied`   | Starts the program, and ends it with the app | The same                                              | Only starts it |

When to use which is in [ffmpeg-runtime.md](./ffmpeg-runtime.md#ending-ffmpeg).

## Paths

- [Check](./data-persistence.md#path-safety) a path from a window, and hand it back as you
  got it.
- Do not split a path from Rust at `/`. On Windows it has `\`.

## Other differences

| What               | Difference                                                        | Where                                        |
| ------------------ | ----------------------------------------------------------------- | -------------------------------------------- |
| Cameras            | `avfoundation`, `dshow`, `/dev/video*`                            | `commands/live/devices.rs`, `live/ffmpeg.rs` |
| Video encoders     | [Tried in an order](./ffmpeg-runtime.md#encoders) for each system | `commands/ffmpeg_encoder.rs`                 |
| Running the models | Hardware chosen for each system                                   | `inference/backend.rs`                       |
| Canvas filters     | `ctx.filter` does nothing in the macOS webview, without an error  | Do not use it                                |
| Full screen        | `Cmd+Ctrl+F` on macOS, `F11` elsewhere                            | `src/lib/menu.ts`                            |
| Tests on Windows   | Need the manifest that `lib.rs` adds to the program               | `lib.rs`                                     |

## Building

```bash
npm run tauri:dev               # Rust without optimization, except DuckDB and import
npm run tauri dev -- --release  # when the models should run at full speed
npm run tauri:build
```

Each system is built on its own runner, see [releases.md](./releases.md). Linux needs these
packages:

```bash
sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf
```
