# Architecture Guide

How DataballPro is put together: windows, actions, files, data and security.
The linked documents go into detail.

## Windows

| Window       | Label              | Opened by                                                | Shows                                                |
| ------------ | ------------------ | -------------------------------------------------------- | ---------------------------------------------------- |
| Main         | `main`             | `tauri.conf.json`, or `recreate_main_window` in `lib.rs` | Video, Pitch, Timeline, Details                      |
| Code Window  | `code-window`      | `src/lib/code-window.ts`                                 | Annotation buttons; can also sit in the Pitch panel  |
| Telestration | `telestration`     | `src/lib/telestration.ts`                                | Drawing on clips, and export of the result           |
| Matrix       | `qualifier-matrix` | `src/lib/matrix-window.ts`                               | Qualifiers counted by Timeline row                   |
| Web Player   | `web-player`       | `src-tauri/src/commands/web_player.rs`                   | A remote page whose video stream the app can capture |

The first four load the same `index.html`, and `App.tsx` picks the root
component from `?window=`.

Each window has its own JavaScript context, so stores are not shared. Windows
talk through events:

- The Code Window and the Matrix send requests to the main window, which changes
  the annotations and sends its state back. The Code Window saves its own layout.
- Telestration takes its project from its URL and saves its drawings itself.

See [cross-window-sync.md](./cross-window-sync.md).

## State

`useState` for one component, Zustand for everything shared, project data
included, and TanStack Query for the preferences only. See
[state-management.md](./state-management.md).

## How an action runs

| Started by                                                     | Path                                                                                                                                                                              |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native menu                                                    | `src/lib/menu.ts` calls a store or a project action. Rust is not involved. Theme and Language send a DOM event (`app:set-theme`, `app:set-language`) that React applies and saves |
| Command palette, `Cmd/Ctrl + D`, the Windows title-bar buttons | The [command system](./command-system.md)                                                                                                                                         |
| Other shortcuts                                                | `src/hooks/use-keyboard-shortcuts.ts` for the app, handlers in the features for the rest. See [keyboard-shortcuts.md](./keyboard-shortcuts.md)                                    |

React calls Rust through [typed commands](./tauri-commands.md). Rust reports the
progress of long jobs through events, listed there too.

## Main window

```
MainWindow
├── AppHeader          # Settings and analysis menu, export menu; on Windows and Linux
│                      # also buttons for the Code Window and Telestration
├── WelcomeScreen      # without a project
├── WorkspaceLayout    # with a project
│   ├── VideoPanel | PitchPanel
│   ├── TimelinePanel
│   └── DetailsPanel
├── StatusBar
└── CommandPalette, dialogs, PerfHud, Toaster
```

## Files

```
locales/                  # Interface texts in eight languages
src/
├── App.tsx               # Startup, and which window this is
├── components/           # Layout, title bar, command palette, ui/ (shadcn)
├── features/             # One folder each, with its components, hooks and utils
│   ├── analysis/         # Statistics, Event Explorer, physical metrics, reliability
│   ├── annotation/       # Details panel, annotation keys
│   ├── codewindow/       # Buttons, templates, recording
│   ├── export/           # Data and video export
│   ├── pitch/            # 2D pitch, overlays, animation export
│   ├── project/          # Welcome screen, project dialogs
│   ├── sync/             # Sync controls, interpolation
│   ├── telestration/     # Telestration window, burn-in export
│   ├── timeline/         # Timeline, its filter, the Matrix window
│   ├── tracking-ai/      # Calibration by points
│   ├── vfx/              # Effects: tools, drawers, schema
│   └── video/            # Player, live view, trimming
├── hooks/                # Shortcuts, language, platform, useAsyncListener
├── i18n/                 # Language setup
├── lib/                  # Commands, menu, window openers, window events, bindings, logger
├── services/             # preferences.ts
├── shared/               # Stores, components and types of more than one feature
└── test/                 # Test setup and mocks

src-tauri/
├── src/                  # See rust-architecture.md
├── capabilities/         # What each window may do
├── permissions/          # Which of our own commands a window may call
├── resources/            # ONNX models, FFmpeg
└── tauri.conf.json
```

## Data

Each project is a folder with two databases: `project.sqlite` for what the user
creates, and `project-tracking.duckdb` for tracking data. They open and close as
one session. See [data-persistence.md](./data-persistence.md).

### Tracking data

```
Files → importProviderBundle → parsers/provider → DuckDB → frames around the playhead → Pitch
```

The app reads CSV, Opta F24/F7 with TRACAB, Opta Match XML with TGV at 10 or
25 Hz, and FIFA EFI. See [provider-data.md](./provider-data.md) and
[tracking-data.md](./tracking-data.md).

### Team sides

Whether a team is home or away is resolved **once**, in Rust, from the provider's
roster (`provider_teams.side`). It travels as `side: TeamSide | null` on player
positions, the player list and the physical metrics.

Never derive it again. Guessing it from the team id measured a club with "Home" in
its id as the home team while it played away. `null` means that the data does not
say, and must not be treated as "away".

### Annotations

```
Button or key → annotationStore → commands.createAnnotation → SQLite
```

A click in the standalone Code Window reaches the main window first, as
`cross:code-window-request`.

## Security Architecture

### What a window may call

`src-tauri/capabilities/` has one file per window for Tauri's own permissions, and
`desktop.json` for the window state. `src-tauri/permissions/` lists our own
commands: `first-party-commands.toml` for the four windows that show our pages,
`web-player.toml` with the single command `report_detected_stream`. The Web Player
loads pages of other people, so give it nothing else.

### Which files the webview may read

The main player gets the video from the app's own media server (`getMediaUrl`).
Telestration reads clips through the asset protocol (`convertFileSrc`), and a few
features read and write files through `@tauri-apps/plugin-fs`. These two are
limited by a scope. The configuration allows the home folder, the app's folders and
its resources; everything else is granted at runtime, in
`src-tauri/src/commands/scope.rs`:

| When                    | Grant                                      |
| ----------------------- | ------------------------------------------ |
| Project opened, created | The project folder and the project's video |
| Video relinked          | The new video                              |

`tauri-plugin-persisted-scope` keeps the grants for the next launch. If a feature
lets the webview read from a new place, grant it there. Without the grant the user
can pick a file that the app then cannot show.

### Which files Rust touches

Commands check every path from the webview with `utils/path.rs`:
`validate_path` for a file that exists, `validate_parent_path` for a file about to
be created, `resolve_within` for a request below a served folder. Files are
written with `utils/fs.rs`. See
[data-persistence.md](./data-persistence.md#path-safety).
