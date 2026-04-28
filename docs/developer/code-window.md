# Code Window

The Code Window is an independent Tauri window providing a visual button-based annotation interface. `CodeButton[]` serves as the **unified data model** for all annotation categories, labels, and keyboard shortcuts.

## Unified Data Model

Previously, annotations used two separate systems (Coding Scheme hierarchy + Code Window flat buttons). Now `CodeButton` is the single source of truth:

| CodeButton field | Maps to Annotation field               |
| ---------------- | -------------------------------------- |
| `category`       | `category` (e.g., "Attack", "Defense") |
| `subcategory`    | `subcategory` (e.g., "Set Play")       |
| `label`          | `label` (e.g., "Corner Kick")          |
| `shortcut`       | Keyboard shortcut key                  |
| `color`          | Button display color                   |

## Architecture

### Store: `useCodeWindowStore`

**Location:** `src/shared/stores/codeWindowStore.ts`

Key responsibilities:

- Load/save `code-window.json` via Tauri commands
- Manage button CRUD (add, update, delete, duplicate)
- Build keyboard shortcut mapping (`mapShortcuts()`)
- Track edit/use mode and pending annotation state

### Shortcut Mapping

`mapShortcuts()` builds a `Record<string, CodeButton>` from all buttons with a `shortcut` field. It's called automatically after any layout mutation (load, add, update, delete, duplicate, setLayout).

Consumers:

- `useAnnotationShortcuts` hook (main window) — keyboard annotation
- `CodeWindowPanel` (code window) — button click annotation

### Files on Disk

| File                 | Format                               | Purpose                                       |
| -------------------- | ------------------------------------ | --------------------------------------------- |
| `code-window.json`   | `{ version, buttons: CodeButton[] }` | Button layout                                 |
| `coding-scheme.json` | Hierarchical JSON                    | Legacy scheme (kept for import compatibility) |

## Two Annotation Entry Points

### 1. Code Window Button Click

**Location:** `src/features/codewindow/components/CodeWindowPanel.tsx` → `handleToggleButton`

Flow:

1. Click button → create annotation with `startFrame = currentFrame`
2. Button enters "recording" state (highlighted)
3. Click again → set `endFrame = currentFrame`, clear pending
4. If different button clicked → auto-close previous, start new

### 2. Keyboard Shortcut (Main Window)

**Location:** `src/features/annotation/hooks/useAnnotationShortcuts.ts`

Flow:

1. Keydown → lookup `codeWindowStore.shortcuts[key]`
2. If found → same toggle logic as button click
3. Toast notification confirms action

## Code Window Keyboard Controls

The Code Window handles `Space`, `ArrowLeft`, `ArrowRight` keyboard events to control the main window's video playback via cross-window events.

See [Cross-Window Sync](./cross-window-sync.md) for event details.

## Import from Coding Scheme

When a JSON coding scheme is imported:

1. `codeStore.importScheme()` saves the JSON file
2. `codeWindowStore.generateFromScheme()` converts the hierarchy to flat `CodeButton[]`
3. `mapShortcuts()` rebuilds the keyboard mapping

For projects that only have `coding-scheme.json` (no `code-window.json`), the system auto-generates buttons on project open.

## Button Positioning

Buttons use **percentage-based positioning** (`x`, `y`, `width`, `height` as 0–100 percentages) for resolution independence. The Code Window can be resized and buttons maintain relative positions.

## Cross-Window Sync

When the Code Window modifies the layout:

1. Auto-save triggers after 1s debounce
2. `emitLayoutChanged({ projectDir })` notifies the main window
3. Main window calls `codeWindowStore.loadLayout()` → `mapShortcuts()` to update shortcuts
