# Keyboard Shortcuts

Centralized keyboard shortcut management using native DOM event listeners.

## Current Shortcuts

| Shortcut               | Mac   | Windows/Linux | Action                                    |
| ---------------------- | ----- | ------------- | ----------------------------------------- |
| Open Preferences       | Cmd+, | Ctrl+,        | Opens settings dialog                     |
| Command Palette        | Cmd+K | Ctrl+K        | Opens command search                      |
| Toggle Pitch Panel     | Cmd+1 | Ctrl+1        | Collapse/expand the Pitch panel           |
| Toggle Details Panel   | Cmd+2 | Ctrl+2        | Collapse/expand the Details panel         |
| Toggle Window Maximize | Cmd+D | Ctrl+D        | Runs the `window-toggle-maximize` command |

There is no left/right sidebar in this app. `WorkspaceLayout` is Video | Pitch
on top, Timeline in the middle, Details at the bottom; Pitch and Details are the
two panels marked `collapsible`, and Cmd+1/Cmd+2 drive those.

## Architecture

App-level shortcuts live in `src/hooks/use-keyboard-shortcuts.ts`, which
`useMainWindowEventListeners` calls from `MainWindow`:

```typescript
export function useKeyboardShortcuts(commandContext: CommandContext) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey) {
        if (e.key === ',') {
          e.preventDefault()
          commandContext.openPreferences()
          return
        }
        if (e.key === '1') {
          e.preventDefault()
          useUIStore.getState().togglePitchPanel()
          return
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [commandContext])
}
```

**Critical**: Use `getState()` to access store data in event handlers to avoid render cascades. See [State Management](./state-management.md#the-getstate-pattern).

The panels themselves are imperative (`ImperativePanelHandle`), so the store
holds the truth and `WorkspaceLayout` pushes it into react-resizable-panels;
the panels' `onCollapse`/`onExpand` push back, so dragging one shut keeps the
shortcut in step.

**Feature shortcuts are separate.** Single-key playback keys (Space/K/J/L,
arrows) live in `VideoPanel`, annotation keys in
`features/annotation/hooks/useAnnotationShortcuts.ts`. Those handlers must bail
on `e.metaKey || e.ctrlKey || e.altKey` — otherwise an app-level combo such as
Cmd+K fires both the palette and the feature shortcut.

Code Window edit mode owns layout shortcuts. While `isEditMode` is true,
`useAnnotationEditing` skips annotation Delete/Backspace and `[`/`]` frame
edits, and `useAnnotationShortcuts` skips tagging keys. This applies even when
no layout item is selected, so a retained timeline selection cannot be changed
while editing headers or tags. Undo/Redo still routes to the layout history;
Delete/Backspace in `CodeWindowPanel` removes only selected layout items.
Arrow keys nudge the selected layout items (0.25%, Shift 1%) while
`layoutOwnsArrowKeys()` holds — Edit mode with at least one selected item. The
frame-step handlers in `VideoPanel` and the standalone Code Window check the
same helper and step frames again once the selection is cleared. A held arrow
key folds its repeats into the first press, so one Undo reverts the whole move.
Annotation shortcuts resume in use mode. Read the current mode with
`useCodeWindowStore.getState()` in each event handler so switching modes takes
effect immediately and does not depend on listener registration order.

## Adding New Shortcuts

### 1. Add to event handler

```typescript
// src/hooks/use-keyboard-shortcuts.ts
if (e.key === '3') {
  e.preventDefault()
  commandContext.myNewAction()
  return
}
```

### 2. Add to native menu (if applicable)

```typescript
// src/lib/menu.ts
await MenuItem.new({
  id: 'my-action',
  text: t('menu.myAction'),
  accelerator: 'CmdOrCtrl+3',
  action: handleMyAction,
})
```

See [Menus](./menus.md) for full menu integration details.

## Modifier Keys

```typescript
// Cross-platform modifier (Cmd on Mac, Ctrl elsewhere)
if (e.metaKey || e.ctrlKey) {
}

// With Shift
if ((e.metaKey || e.ctrlKey) && e.shiftKey) {
}

// Function keys (no modifier needed)
if (e.key === 'F1') {
}
```

**Always call `e.preventDefault()`** to prevent browser defaults (like Cmd+, opening browser settings).

## Why Native DOM Events

Native DOM event listeners are used instead of libraries like `react-hotkeys-hook` because they provide more reliable execution in the Tauri environment.

## Conventions

| Pattern         | Keys                |
| --------------- | ------------------- |
| Preferences     | Cmd/Ctrl + ,        |
| Search/Command  | Cmd/Ctrl + K        |
| Panel toggles   | Cmd/Ctrl + 1,2,3... |
| File operations | Cmd/Ctrl + N,O,S    |
| Undo            | Cmd/Ctrl + Z        |
| Redo            | Cmd/Ctrl + Shift+Z  |

## Troubleshooting

| Issue                             | Check                                                                 |
| --------------------------------- | --------------------------------------------------------------------- |
| Shortcuts not firing              | `useMainWindowEventListeners` called in MainWindow                    |
| Browser intercepts shortcut       | Add `e.preventDefault()`                                              |
| Different behavior Mac vs Windows | Test `e.metaKey \|\| e.ctrlKey`                                       |
| Nothing happens on Cmd+,          | macOS may route it to the native menu accelerator instead — see below |

`Cmd+,` has two paths: the DOM listener above, and the native menu item in
`src/lib/menu.ts` carrying `accelerator: 'CmdOrCtrl+,'`. On macOS the menu
usually wins and the webview never sees the keystroke. Both paths log, so the
console says which one ran:

- `Preferences shortcut handled by the DOM listener` (debug) — DOM path
- `Preferences opened from the native menu (click or ⌘,)` (info) — menu path

Neither line means the keystroke reached the app at all.

## Timeline replacement scope

| Mode                    | Tag key                      | Enter / Esc           | Delete / Backspace                | Undo / Redo                       |
| ----------------------- | ---------------------------- | --------------------- | --------------------------------- | --------------------------------- |
| Use, ordinary recording | Start/end annotation         | No replacement action | Annotation editing in main window | Annotation history in main window |
| Use, tag replacement    | Choose latest draft          | Commit / cancel draft | Suspended                         | Annotation history suspended      |
| Edit                    | Annotation tagging suspended | No replacement action | Selected layout items only        | Layout history                    |

During a replacement session, tag keys select the draft before either annotation
recording path reads pending. Annotation Undo/Redo, Delete/Backspace, and start/end
frame shortcuts are suspended; plain Enter saves and Esc cancels. Inputs/contenteditable, the command
palette and open dialogs own their keyboard first. VideoPanel checks bound tag
keys before K/J/L playback actions, independent of listener order. Unbound video
controls remain available. The standalone Code Window routes tag keys, Enter and Esc
to the main authority with its observed revision/session, and suppresses key
repeat without letting a bound playback key fall through.

Save accepts plain Enter only; modifiers, key repeat and IME composition cannot
commit a replacement. The handler prevents Enter's native button click before
committing so a focused tag button cannot also start recording or change the
candidate. Keep this behavior synchronized with `timeline.retag.preview` in
all eight locales and the help center's keyboard reference.

The overlap toggle and marker buttons handle Enter/Space locally, so activating
them does not also commit a replacement or trigger a recording/playback shortcut.
An open overlap popover owns its keyboard input and closes with Escape. It can
show a replacement target, but selection of any other participant remains
disabled until the retag session ends. Overlap detection has no global shortcut.
