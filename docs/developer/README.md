# Developer Documentation

Technical documentation for building and extending Databallpro — a Tauri-based video annotation desktop application. These docs describe established patterns and are intended for both human developers and AI coding agents.

## Architecture & Patterns

| Document                                      | Description                                                        |
| --------------------------------------------- | ------------------------------------------------------------------ |
| [Architecture Guide](./architecture-guide.md) | High-level overview, mental models, system architecture            |
| [Rust Architecture](./rust-architecture.md)   | Rust module organization and patterns                              |
| [State Management](./state-management.md)     | Shared/persistent Zustand state, preferences Query, stores catalog |
| [Error Handling](./error-handling.md)         | Error propagation, user feedback, retry patterns                   |

## Core Systems

| Document                                      | Description                                              |
| --------------------------------------------- | -------------------------------------------------------- |
| [Command System](./command-system.md)         | Unified action dispatch, command registration            |
| [Keyboard Shortcuts](./keyboard-shortcuts.md) | Global shortcuts, layout/annotation ownership, Enter/Esc |
| [Menus](./menus.md)                           | Native menu building with i18n                           |
| [Cross-Window Sync](./cross-window-sync.md)   | Multi-window event system (Main ↔ Code Window)           |
| [Tauri Commands](./tauri-commands.md)         | Type-safe Rust-TypeScript bridge (tauri-specta)          |
| [Tauri Plugins](./tauri-plugins.md)           | Plugin usage and configuration                           |

## Feature Systems

| Document                                      | Description                                                                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| [Code Window](./code-window.md)               | Annotation and qualifier buttons, linked codes, templates (FIFA), timeline grouping and tag replacement, placement and closing |
| [Export System](./export-system.md)           | Fused data export, annotations-only export, CSV/JSON                                                                           |
| [Telestration VFX](./telestration-vfx.md)     | Effect system: tool descriptors, drawers, follow, schema                                                                       |
| [Telestration Holds](./telestration-holds.md) | Freeze-frame inserts: two-clock model, hold-aware export                                                                       |
| [FFmpeg Runtime](./ffmpeg-runtime.md)         | Runtime ownership, capabilities, encoder fallback                                                                              |
| [Tracking Data](./tracking-data.md)           | Provider import, Pitch projection/labels, sync, DuckDB                                                                         |
| [Provider Bundles](./provider-bundles.md)     | F24/F7 + TRACAB, Match XML + TGV and FIFA EFI side by side: import to export                                                   |

## UI & UX

| Document                                   | Description                                                            |
| ------------------------------------------ | ---------------------------------------------------------------------- |
| [UI Patterns](./ui-patterns.md)            | CSS architecture, components, timeline snapping and overlap indicators |
| [Internationalization](./i18n-patterns.md) | Eight application languages, help-center locales, RTL                  |
| [Notifications](./notifications.md)        | Toast and native notifications                                         |
| [Cross-Platform](./cross-platform.md)      | Window chrome, close/exit paths, child processes, release targets      |

## Data & Storage

| Document                                  | Description                                  |
| ----------------------------------------- | -------------------------------------------- |
| [Data Persistence](./data-persistence.md) | Project layout, atomic writes, SQLite/DuckDB |
| [External APIs](./external-apis.md)       | Network access, HLS proxy, log redaction     |

## Quality & Tooling

| Document                                              | Description                                             |
| ----------------------------------------------------- | ------------------------------------------------------- |
| [Static Analysis](./static-analysis.md)               | ESLint, Prettier, ast-grep, knip, jscpd, React Compiler |
| [Writing ast-grep Rules](./writing-ast-grep-rules.md) | AI reference for creating custom rules                  |
| [Testing](./testing.md)                               | Test patterns, Tauri mocking                            |
| [Bundle Optimization](./bundle-optimization.md)       | Bundle size management                                  |
| [Logging](./logging.md)                               | Rust and TypeScript logging                             |
| [Writing Docs](./writing-docs.md)                     | Guide for creating and maintaining these docs           |

## Release & Distribution

| Document                  | Description                            |
| ------------------------- | -------------------------------------- |
| [Releases](./releases.md) | Release process, signing, auto-updates |

---

**Updating these docs:** When adding new patterns or systems, update the relevant doc file and add a link here if creating a new document.
