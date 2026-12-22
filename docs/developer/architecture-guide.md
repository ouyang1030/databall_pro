# Architecture Guide

High-level architectural overview and mental models for Databallpro — a Tauri-based video annotation desktop application.

## Philosophy

1. **Clarity over Cleverness** - Predictable patterns over magic
2. **AI-Friendly Architecture** - Clear patterns that AI agents can follow
3. **Performance by Design** - Patterns that prevent common performance pitfalls
4. **Security First** - Built-in security patterns for file system operations
5. **Extensible Foundation** - Easy to add new features without refactoring

## Application Overview

Databallpro is a multi-window desktop app for video annotation and movement data analysis. The main window provides video playback, timeline editing, pitch visualization, and annotation management. A separate Code Window provides a button-based annotation interface.

## Mental Models

### The "Onion" State Architecture

State management follows a three-layer hierarchy:

```
┌─────────────────────────────────────┐
│           useState                  │  ← Component UI State
│  ┌─────────────────────────────────┐│
│  │          Zustand                ││  ← Shared state, persistent included
│  │  ┌─────────────────────────────┐││
│  │  │      TanStack Query         │││  ← Preferences only
│  │  └─────────────────────────────┘││
│  └─────────────────────────────────┘│
└─────────────────────────────────────┘
```

**Decision Tree:**

```
Is this data needed across multiple components?
├─ No → useState
└─ Yes → Zustand, including persistent and cross-window domains

App preferences follow the existing src/services/preferences.ts Query module.
```

See [state-management.md](./state-management.md) for implementation details.

For example, `uiStore` persists Code Window placement while keeping native-window
availability and dialogs transient. The main window owns placement writes;
standalone windows send requests through the event bridge.

### Event-Driven Bridge

Rust and React communicate through events for loose coupling:

```
Rust Menu Click → Event Emission → React Listener → Command Execution → State Update
Keyboard Shortcut → Event Handler → Command Execution → State Update
Command Palette → Command Selection → Command Execution → State Update
```

This ensures the same actions work consistently across all interaction methods.

### Command-Centric Design

All user actions flow through a centralized [command system](./command-system.md):

- **Commands** are pure objects with `execute()` functions
- **Context** provides all state and actions commands need
- **Registration** merges commands from different domains at runtime

This decouples UI triggers from implementations and enables consistent behavior.

## Pattern Dependencies

```
Command System
├── Depends on: State Management (context)
├── Integrates with: Keyboard Shortcuts, Menus
└── Enables: Consistent behavior across UI

State Management
├── Enables: Performance (getState pattern)
├── Supports: Data Persistence, UI State
└── Foundation for: All other systems

Event-Driven Bridge
├── Enables: Rust-React communication
├── Supports: Security (validation in Rust)
└── Foundation for: Menus, Updates, Notifications

Cross-Window Sync
├── Enables: Code Window ↔ Main Window communication
├── Uses: Tauri global events (emit/listen)
└── Foundation for: Annotation sync, playback control
```

## Core Systems

| System               | Documentation                                    |
| -------------------- | ------------------------------------------------ |
| Command System       | [command-system.md](./command-system.md)         |
| Keyboard Shortcuts   | [keyboard-shortcuts.md](./keyboard-shortcuts.md) |
| Native Menus         | [menus.md](./menus.md)                           |
| Cross-Window Sync    | [cross-window-sync.md](./cross-window-sync.md)   |
| Data Persistence     | [data-persistence.md](./data-persistence.md)     |
| Export System        | [export-system.md](./export-system.md)           |
| Internationalization | [i18n-patterns.md](./i18n-patterns.md)           |
| Cross-Platform       | [cross-platform.md](./cross-platform.md)         |

## Component Hierarchy

### Main Window

```
MainWindow (Top-level orchestrator)
├── AppHeader (Title bar + toolbar)
│   ├── MacOSWindowControls / WindowsWindowControls
│   ├── Settings dropdown (Project Settings, Import Scheme, Import Tracking, Preferences)
│   ├── Export dropdown (Fused Data, Annotations Only)
│   └── Code Window button (opens independent window)
├── WelcomeScreen (shown when no project open)
│   ├── RecentProjectsList
│   ├── New Project button
│   └── Open Project button
├── WorkspaceLayout (shown when project is open)
│   ├── Top Zone (horizontal split)
│   │   ├── VideoPanel (video player + controls)
│   │   └── PitchPanel (2D pitch visualization)
│   ├── Timeline Zone
│   │   └── TimelinePanel
│   │       ├── TimelineRuler (frame/time scale)
│   │       ├── TrackLabels (annotation category labels)
│   │       ├── TimelineTracks (annotation clips per track)
│   │       ├── GapLayer (tracking data gaps overlay)
│   │       └── Playhead (current frame indicator)
│   └── Details Zone (collapsible)
│       └── DetailsPanel (annotation editing)
├── StatusBar (application state display)
└── Global Overlays
    ├── CommandPalette (Cmd+K)
    ├── AboutDialog
    ├── NewProjectDialog
    └── Toaster (notifications)
```

### Code Window (Independent Window)

```
CodeWindowPanel (standalone window)
├── Toolbar
│   ├── Edit/Use mode toggle
│   ├── Add button (edit mode only)
│   └── Template button (edit mode only)
├── Canvas
│   ├── CodeButton[] (draggable, percentage-positioned)
│   └── ButtonPropertiesPanel (edit mode overlay)
└── Keyboard listeners (Space, Arrow keys → cross-window events)
```

## File Organization

```
locales/                      # Translation JSON files (en, zh, de, fr, es, ja, ko, ar)
src/
├── app/
│   ├── providers/            # React context providers
│   └── routes/               # App routing
├── components/
│   ├── layout/               # MainWindow, WorkspaceLayout, AppHeader
│   ├── command-palette/      # Command palette system
│   ├── titlebar/             # Window controls (macOS, Windows)
│   └── ui/                   # Shadcn UI components
├── features/                 # Feature-based modules
│   ├── annotation/           # Annotation system
│   │   ├── components/       #   DetailsPanel, ImportSchemeDialog, ClipPreviewDialog
│   │   ├── hooks/            #   useAnnotationShortcuts, useAnnotationEditing
│   │   ├── types/
│   │   └── utils/
│   ├── codewindow/           # Code Window system
│   │   ├── components/       #   CodeWindowPanel, CodeButton, ButtonPropertiesPanel
│   │   └── hooks/
│   ├── video/                # Video playback
│   │   ├── components/       #   VideoPanel
│   │   ├── hooks/
│   │   └── utils/
│   ├── timeline/             # Timeline display and interaction
│   │   ├── components/       #   TimelinePanel, TimelineClip, Playhead, etc.
│   │   ├── hooks/
│   │   ├── stores/
│   │   └── utils/
│   ├── pitch/                # Pitch/field visualization
│   │   ├── components/       #   PitchPanel, PitchCanvas
│   │   ├── hooks/
│   │   ├── stores/
│   │   └── utils/
│   ├── sync/                 # Tracking data sync
│   │   ├── components/       #   SyncControls
│   │   └── utils/            #   Interpolation algorithms
│   ├── export/               # Data export
│   │   ├── components/       #   DataExportDialog, VideoExportDialog
│   │   └── types/
│   ├── analysis/             # Analysis tools
│   │   ├── components/       #   ReliabilityDialog, the Analysis menu's four dialogs, ScopeBar, StatsReview
│   │   ├── hooks/
│   │   └── utils/
│   ├── project/              # Project management
│   │   ├── components/       #   NewProjectDialog, ProjectSettingsDialog, WelcomeScreen
│   │   ├── hooks/            #   useOpenProject, useCreateProject
│   │   └── types/
│   └── import/               # Data import
├── hooks/                    # Global custom React hooks
├── i18n/                     # Internationalization config
├── lib/
│   ├── commands/             # Command system implementation
│   ├── cross-window-sync.ts  # Cross-window event system
│   ├── bindings.ts           # tauri-specta generated bindings
│   ├── logger.ts             # Logging utility
│   └── menu.ts               # Native menu builder
├── shared/
│   ├── stores/               # Every cross-feature Zustand store
│   │   ├── projectStore.ts
│   │   ├── playbackStore.ts
│   │   ├── annotationStore.ts
│   │   ├── codeWindowStore.ts
│   │   ├── trackingStore.ts
│   │   ├── calibrationStore.ts
│   │   ├── undoStore.ts
│   │   ├── uiStore.ts        # UI state (dialogs, panels)
│   │   └── liveStore.ts      # Live-capture session state
│   └── components/           # Shared UI components (StatusBar, etc.)
└── types/                    # Shared TypeScript types

src-tauri/
├── src/
│   ├── commands/             # Tauri command handlers
│   │   ├── annotation.rs     #   CRUD annotations (SQLite)
│   │   ├── code_window.rs    #   Load/save code-window.json
│   │   ├── export.rs         #   Fused data & annotations export
│   │   ├── gaps.rs           #   Tracking data gap detection
│   │   ├── project.rs        #   Project create/open/update
│   │   ├── tracking.rs       #   CSV import, data loading
│   │   ├── video.rs          #   Video file operations
│   │   └── ...
│   ├── models/               # Data models (Rust structs + specta)
│   │   ├── annotation.rs
│   │   ├── code_window.rs
│   │   ├── project.rs
│   │   └── tracking.rs
│   ├── db/
│   │   ├── sqlite.rs         #   SQLite (annotations, project metadata)
│   │   └── duckdb.rs         #   DuckDB (tracking data — high-performance analytics)
│   ├── parsers/              # CSV parsers for tracking data
│   └── lib.rs                # App setup, command registration
├── capabilities/             # Tauri v2 permission capabilities
└── tauri.conf.json           # Tauri configuration
```

## Multi-Window Architecture

This app uses three windows:

1. **Main Window** (`main`) — Full workspace with video, timeline, pitch, details
2. **Code Window** (`code-window`) — Independent annotation button panel
3. **Telestration** (`telestration`) — Drawing, effects and burn-in export for
   clips. Created at runtime by `src/lib/telestration.ts`.

### Key Constraints

- **Zustand stores are NOT shared** across Tauri webview windows — each window has its own JavaScript context
- **Tauri global events** bridge the gap via `emit()` / `listen()`
- Each window has its own HTML entry point and React root

### Cross-Window Communication

Defined in `src/lib/cross-window-sync.ts`:

| Event                      | Direction          | Purpose                                          |
| -------------------------- | ------------------ | ------------------------------------------------ |
| `cross:playback-sync`      | Main → Code Window | Broadcast current frame and playing state        |
| `cross:toggle-playback`    | Code Window → Main | Request play/pause toggle                        |
| `cross:step-frame`         | Code Window → Main | Request frame step (forward/backward)            |
| `cross:annotation-changed` | Code Window → Main | Notify annotation created/ended                  |
| `cross:layout-changed`     | Code Window → Main | Notify button layout changed (shortcuts updated) |

### Async Listener Cleanup Pattern

Tauri `listen()` returns `Promise<UnlistenFn>`, which can resolve after a component unmounts. In React components, subscribe via `useAsyncListener` (`src/hooks/useAsyncListener.ts`), which encapsulates the `cancelled` flag and shutdown-rejection guard automatically:

```typescript
useAsyncListener(onSomeEvent, payload => {
  // handle event
})
```

Only hand-roll `let cancelled = false` + `let unlisten` when combining a listener with imperative setup inside a non-component module or complex multi-resource effect.

## Data Architecture

### Dual Database Strategy

| Database                  | Engine | Purpose                                             |
| ------------------------- | ------ | --------------------------------------------------- |
| `project.sqlite`          | SQLite | Annotations, project metadata, VFX, calibrations    |
| `project-tracking.duckdb` | DuckDB | Tracking data (high-performance columnar analytics) |

Both files live in the project directory and are opened and published as one
session. See [data-persistence.md](./data-persistence.md).

### Tracking Data Flow

```
CSV File → stream_csv_tracking() → Bounded batches → DuckDB
                                                       ↓
Export ← Add epoch back ← DuckDB query ← Interpolation ← Video time conversion
```

### Team Sides

A team's side (home / away) is resolved **once**, in Rust, from the provider
roster (`provider_teams.side`), and travels on the wire as `side: TeamSide |
null` on player positions, the player list and the physical-metric rows.

Nothing downstream re-derives it. Two heuristics used to guess a side by
substring-matching the team id (`teamSide.ts` in the webview, an `is_home`
closure in `db/frames.rs`), which mislabelled any club whose id contains
"Home" while playing away — colouring, grouping and measuring it as the home
team for the whole match. `null` means the dataset never attributed the player
to a side and must not be treated as "away".

### Annotation Data Flow

```
User Action (button/keyboard)
  → annotationStore.addAnnotation()
    → commands.createAnnotation() [Tauri IPC]
      → SQLite INSERT
        → Emit cross-window event (if from Code Window)
          → Main window reloads annotations
```

## Security Architecture

### Tauri Capabilities

Tauri v2 uses a permission-based capabilities system. Each window only gets the permissions it needs.

**Location:** `src-tauri/capabilities/default.json`

**Key rules:**

- Use specific window labels, not `["*"]`
- Only add permissions actually needed
- Remote content (if any) should have minimal permissions

### Runtime Scope Grants

The webview reads project media directly through the asset protocol
(`convertFileSrc`) and a few files through `@tauri-apps/plugin-fs`. Both are
gated by a scope, and the project directory and video path are only known at
runtime — which is why `assetProtocol.scope` used to carry a bare `**`.

It no longer does. Paths are granted as they become known:

| When                  | Grant                                                      |
| --------------------- | ---------------------------------------------------------- |
| Project open / create | project directory (recursive) + the project's video (file) |
| Video relink          | the newly linked video (file)                              |

`commands::scope` is the only place that hands a path to a scope, and
`tauri-plugin-persisted-scope` writes the grants to disk so the next launch
starts with them. **When adding a flow where the webview reads a new location,
grant it there** — the symptom of a missing grant is a file the user picked
that the app then cannot display.

Narrowing the config was not enough on its own. `Scope::new` seeds the scope
from `tauri.conf.json`, `allowed_patterns()` returns that whole set, and
`persisted-scope` writes it out on every `PathAllowed` event — one of which
fires whenever the user picks a file, because `tauri-plugin-dialog` calls
`tauri::scope::Scopes::allow_file`, and that _is_ the asset-protocol scope. So
an install that ever ran a build carrying `**` had `**` on disk, restored at
every launch regardless of the config. `commands::scope::reset_persisted_asset_scope`
clears that file once, before `persisted-scope` initialises (it is registered
as a plugin ahead of it in `lib.rs`, since plugins initialise in order). The
paths it drops are re-granted the next time the project is opened.

### Rust-First Security

All file operations happen in Rust with built-in validation:

```rust
fn is_blocked_directory(path: &Path) -> bool {
    let blocked_patterns = ["/System/", "/usr/", "/etc/", "/.ssh/"];
    blocked_patterns.iter().any(|pattern| path.starts_with(pattern))
}
```

### Atomic File Operations

Any file a reader could observe half-written is written beside its destination
and renamed over it, through the one helper in `src-tauri/src/utils/fs.rs`:

```rust
crate::utils::fs::write_atomically(&dest, |writer| Ok(writer.write_all(bytes)?))?;
```

Do not hand-roll temp-then-rename; see
[data-persistence.md](./data-persistence.md) for what the helper gets right.

See [Tauri Security Documentation](https://v2.tauri.app/security/) for detailed guidance.

## Type-Safe Tauri Commands

All Tauri commands use [tauri-specta](https://github.com/specta-rs/tauri-specta) for type safety:

```typescript
// ✅ GOOD: Type-safe with autocomplete
import { commands } from '@/lib/bindings'

const result = await commands.loadPreferences()
if (result.status === 'ok') {
  console.log(result.data.theme)
}

// ❌ BAD: String-based invoke (no type safety)
const prefs = await invoke<AppPreferences>('load_preferences')
```

See [tauri-commands.md](./tauri-commands.md) for adding new commands.

## Quality Gates

Before any changes are committed:

```bash
npm run check:all
```

See [static-analysis.md](./static-analysis.md) for all tools included.

## Anti-Patterns to Avoid

| Anti-Pattern                    | Why It's Bad                        | Do This Instead               |
| ------------------------------- | ----------------------------------- | ----------------------------- |
| State in wrong layer            | Confuses ownership, breaks patterns | Follow the onion model        |
| Direct Rust-React coupling      | Tight coupling, hard to maintain    | Use command system and events |
| Store subscription in callbacks | Causes render cascades              | Use `getState()` pattern      |
| Skipping input validation       | Security vulnerabilities            | Always validate in Rust       |
| Magic/implicit patterns         | Hard for AI and humans to follow    | Prefer explicit, clear code   |
| Sharing Zustand across windows  | JS contexts are isolated            | Use cross-window events       |
| Uncleaned async listeners       | Race condition on early unmount     | Use `useAsyncListener` hook   |

## Adding New Features

1. **Commands** - Add to appropriate command group file
2. **State** - Choose appropriate layer (`useState` or Zustand; TanStack Query is for `preferences.ts` only)
3. **UI** - Follow component architecture, place in appropriate `features/` module
4. **Persistence** - Use established [data-persistence.md](./data-persistence.md) patterns
5. **Cross-Window** - If the feature spans windows, add events to `cross-window-sync.ts`
6. **Testing** - Add tests following [testing.md](./testing.md) patterns
7. **Documentation** - Update relevant docs
