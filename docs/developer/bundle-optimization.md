# Installer Size

The installer holds the frontend, the Rust program, two models and FFmpeg. Each compresses
differently, so compare whole installers and not the sizes of the parts.

| Part     | Kept small by                                                                                                                                      |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files    | `src-tauri/bundle-resources/{macos,windows,linux}.json` names each file that goes in. See [releases.md](./releases.md#installers-on-your-computer) |
| Rust     | `[profile.release]` in `src-tauri/Cargo.toml`: optimized for size, thin LTO, no symbols                                                            |
| Tauri    | `removeUnusedCommands` drops the plugin commands that no window may call                                                                           |
| FFmpeg   | Built without `ffplay`, `ffprobe`, documentation and debug information                                                                             |
| Frontend | Vite copies all of `public/`, so original artwork stays in `assets/branding/`                                                                      |

To measure a change, build the installer before and after it from the same source, models and
toolchain, and compare the bytes:

```bash
npm run tauri:build
```

Smaller must not mean slower or less. After a change to the Rust profile, the models or FFmpeg,
also compare the start of the app, the first and the later detections, the CPU fallback,
playback, export and live capture on the same computer.
