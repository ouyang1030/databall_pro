# Developer Documentation

How DataballPro is built and extended, for developers and AI coding agents. Start with the
[Architecture Guide](./architecture-guide.md), then read the document for the part you change.

## Structure

| Document                                      | About                                                            |
| --------------------------------------------- | ---------------------------------------------------------------- |
| [Architecture Guide](./architecture-guide.md) | Windows, state, data, security: the whole app on one page        |
| [Rust Architecture](./rust-architecture.md)   | Modules, database sessions, AI jobs                              |
| [State Management](./state-management.md)     | Where state goes, and the list of stores                         |
| [Tauri Commands](./tauri-commands.md)         | Calling Rust, adding a command, events, AI tracking, calibration |
| [Error Handling](./error-handling.md)         | From a Rust error to a message                                   |
| [Data Persistence](./data-persistence.md)     | Project folder, paths, atomic writes, migrations                 |
| [Cross-Window Sync](./cross-window-sync.md)   | Events between windows                                           |

## Features

| Document                                      | About                                                      |
| --------------------------------------------- | ---------------------------------------------------------- |
| [Code Window](./code-window.md)               | Buttons, qualifiers, templates, changing tags, placement   |
| [Tracking Data](./tracking-data.md)           | Import, synchronization, DuckDB, Pitch overlays, analysis  |
| [Provider Data](./provider-data.md)           | F24/F7 + TRACAB, Match XML + TGV and FIFA EFI side by side |
| [Export System](./export-system.md)           | Data files, and the video of chosen annotations            |
| [Telestration VFX](./telestration-vfx.md)     | Drawing tools and effects                                  |
| [Telestration Holds](./telestration-holds.md) | Freeze frames: two clocks, export                          |
| [FFmpeg Runtime](./ffmpeg-runtime.md)         | Which FFmpeg runs, ending it, encoders, live capture       |

## Interface

| Document                                      | About                                               |
| --------------------------------------------- | --------------------------------------------------- |
| [UI Patterns](./ui-patterns.md)               | Colours, components, dialogs, snapping and overlaps |
| [Translations](./i18n-patterns.md)            | Eight languages, right to left, the help centre     |
| [Keyboard Shortcuts](./keyboard-shortcuts.md) | Where each key is handled, and which mode owns it   |
| [Menus](./menus.md)                           | The native menu bar                                 |
| [Command System](./command-system.md)         | The command palette                                 |
| [Notifications](./notifications.md)           | Messages to the user                                |

## Platforms and tools

| Document                                                  | About                                        |
| --------------------------------------------------------- | -------------------------------------------- |
| [Cross-Platform](./cross-platform.md)                     | Differences between macOS, Windows and Linux |
| [Tauri Plugins](./tauri-plugins.md)                       | Plugins and permissions                      |
| [Network Access](./external-apis.md)                      | What uses the network, and the HLS proxy     |
| [Logging](./logging.md)                                   | Where logs go, and what must not be in them  |
| [Testing](./testing.md)                                   | Vitest and `cargo test`                      |
| [Static Analysis](./static-analysis.md)                   | Checks, and the app's own rules              |
| [Writing ast-grep Rules](./writing-ast-grep-rules.md)     | Adding such a rule                           |
| [Performance Benchmarking](./performance-benchmarking.md) | Measuring the Pitch and the panels           |
| [Installer Size](./bundle-optimization.md)                | What keeps the installer small               |
| [Releases](./releases.md)                                 | Publishing a version, signing, updates       |

When you add a document, add it here. See [Writing Docs](./writing-docs.md).
