# Cross-Window Sync

Multi-window event system for communication between the Main Window and Code Window.

## Overview

Tauri windows run in separate JavaScript contexts — they cannot share React state, Zustand stores, or variables directly. All cross-window communication uses Tauri's global event system (`emit` / `listen` from `@tauri-apps/api/event`).

**Implementation:** `src/lib/cross-window-sync.ts`

## Event Catalog

| Event Name                      | Direction                  | Payload                                  | Purpose                                       |
| ------------------------------- | -------------------------- | ---------------------------------------- | --------------------------------------------- |
| `cross:playback-sync`           | Main → Code Window         | `{ currentFrame, isPlaying }`            | Broadcast playback state                      |
| `cross:toggle-playback`         | Code Window → Main         | (none)                                   | Request play/pause toggle                     |
| `cross:step-frame`              | Code Window → Main         | `{ direction: 'forward' \| 'backward' }` | Request frame step                            |
| `cross:annotation-changed`      | Main/Rust → listeners      | `{ projectDir, projectId }`              | Refresh committed annotations                 |
| `cross:layout-changed`          | Code Window → Main         | `{ projectDir }`                         | Notify button layout changed                  |
| `cross:embed-code-window`       | Code Window → Main         | `{ embed: boolean }`                     | Apply and persist placement                   |
| `cross:code-window-request`     | Code Window → Main         | `CodeWindowRequest`                      | Route tag/edit/save/cancel/connection actions |
| `cross:code-window-state`       | Main → Code Window         | `CodeWindowSnapshot`                     | Mirror session, mode and pending              |
| `cross:project-changed`         | Main → auxiliary windows   | `{ projectDir }`                         | Load the active project                       |
| `cross:project-cleared`         | Main → auxiliary windows   | (none)                                   | Clear project state                           |
| `cross:request-current-project` | Auxiliary windows → Main   | (none)                                   | Request active project fallback               |
| `cross:language-changed`        | Any window → other windows | `{ language }`                           | Keep translated UI in sync                    |
| `cross:matrix-state`            | Main → Matrix window       | `MatrixWindowSnapshot`                   | Everything the Matrix window shows            |
| `cross:matrix-request`          | Matrix window → Main       | `MatrixWindowRequest`                    | Play, steer the list, change rows and filter  |

One cross-window event predates this module and still uses bare `emit`/`listen`
rather than going through `cross-window-sync.ts`. It is listed here so the
catalog is complete; new events do **not** follow its example.

| Event Name      | Direction                | Payload     | Purpose                      | Why it is outside the module                                                |
| --------------- | ------------------------ | ----------- | ---------------------------- | --------------------------------------------------------------------------- |
| `theme-changed` | Main → auxiliary windows | `{ theme }` | Propagate the resolved theme | Predates the module; emitted from `ThemeProvider` before any project exists |

## API

### Playback and change notifications (fire and forget)

```typescript
emitPlaybackSync({ currentFrame: 42, isPlaying: true })
emitTogglePlayback()
emitStepFrame('forward')
emitAnnotationChanged({ projectDir: '/path', projectId: 'abc' })
emitLayoutChanged({ projectDir: '/path' })
```

Placement and authoritative request/snapshot emitters return `Promise<void>`.
Await embedding emission before closing the standalone window, and await the
`closed` request in the close handler. An emission promise confirms transport,
while the snapshot/ready exchange confirms the main authority is available.

### Listeners (return unlisten function)

```typescript
const unlisten = await onPlaybackSync(({ currentFrame, isPlaying }) => { ... })
const unlisten = await onTogglePlayback(() => { ... })
const unlisten = await onStepFrame((direction) => { ... })
const unlisten = await onAnnotationChanged(({ projectDir, projectId }) => { ... })
const unlisten = await onLayoutChanged(({ projectDir }) => { ... })
```

## Listener Cleanup Pattern

All listeners return `Promise<UnlistenFn>`. Since `listen()` is async, a component may unmount before the promise resolves. In React components, use `useAsyncListener` (`@/hooks/useAsyncListener`):

```typescript
import { useAsyncListener } from '@/hooks/useAsyncListener'

useAsyncListener(onSomeEvent, payload => {
  // Handle event
})
```

Pass `{ enabled: !embedded }` for conditional listeners and `{ label: 'playback sync' }` to name the listener in the warning logged if registration fails. Internally, `useAsyncListener` tracks a `cancelled` flag to unsubscribe immediately on early unmount, logs a warning if registration fails while mounted, and ignores benign rejections after unmount during app shutdown.

## Data Flow Examples

### Playback Sync (Main → Code Window)

```
MainWindow: useEffect on currentFrame
  → emitPlaybackSync({ currentFrame, isPlaying })
    → Tauri global event
      → CodeWindowPanel: onPlaybackSync listener
        → usePlaybackStore.getState().setCurrentFrame(frame)
```

The main window uses a `lastEmittedFrame` ref to avoid redundant emissions.

### Keyboard Control (Code Window → Main)

```
CodeWindowPanel: keydown handler (Space/Arrow)
  → emitTogglePlayback() or emitStepFrame(direction)
    → Tauri global event
      → VideoPanel: onTogglePlayback/onStepFrame listener
        → togglePlayPause() or stepForward()/stepBackward()
```

### Annotation Flow (Code Window request → Main mutation)

```
CodeWindowPanel: button click
  → cross:code-window-request
    → Main: codeWindowAuthority.handle()
      → triggerButton(): a qualifier button → triggerQualifierButton()
      → triggerCodeButton()
        → active retag session: select draft and publish snapshot
        → ordinary recording: await annotationStore mutation
          → emitAnnotationChanged({ projectDir, projectId })
            → MainWindow: filter active project and reload annotations
```

Embedded Code Window clicks call `triggerButton()` directly in the main
window. A committed tag replacement goes through `retag_annotation`, whose Rust
transaction emits the change notification only after a changed commit.

### Placement and Close (Code Window → Main)

Embedding emits `cross:embed-code-window`, and MainWindow updates the persisted
`uiStore.codeWindowEmbedded` flag. The child then requests close, emits its
client-fenced `closed` action, and lets Tauri destroy the native window. Closing
only changes availability and any unsaved replacement session; it does not reset
the saved placement. Detaching uses `openCodeWindow()` in the main window, with
rollback when creation or focusing fails.

## Adding a New Event

1. Add event constant: `const MY_EVENT = 'cross:my-event'`
2. Add payload interface (if needed)
3. Add emitter function: `export function emitMyEvent(payload) { emit(MY_EVENT, payload) }`
4. Add listener function: `export function onMyEvent(callback) { return listen(MY_EVENT, ...) }`
5. Wire up emitter in the sending window's component
6. Subscribe in the receiving window's component with `useAsyncListener`
7. Add tests in `src/lib/cross-window-sync.test.ts`

## Qualifier matrix window

The Matrix window (`QualifierMatrixWindow`) computes nothing and reads or
writes no project data. `useQualifierMatrixAuthority` mounts in MainWindow and
builds `cross:matrix-state` snapshots from the Timeline's `qualifierMatrixStore`
source, the clip list, the hidden groups and the Code Window layout (for the
order of qualifiers). It sends only while the Matrix window is open — set by
`openMatrixWindow`, by any request, or on mount by finding the window after the
main window reloaded — and only when the snapshot changed; it does not follow
the playhead. A snapshot carries `authorityId` and `sequence`: the Matrix window
drops older sequences of the same authority and takes any from a new one
(`newerSnapshot`).

`cross:matrix-request` kinds: `snapshot` (sent on mount, retried at 0.5, 1.5
and 3 s until a snapshot arrives), `play` (a row key or null, a qualifier or
null), `playlist` (previous, next, close), `grouping` (the row control, wherever the
rows can switch), `filter` (the whole new `TimelineFilter`; the panel shows the
`options` of the snapshot) and `hiddenGroups`, all applied to the main window's
`uiStore`. Every kind
but `snapshot` names the project and is ignored for another one; `play` does
nothing without a video or during a tag change, which the snapshot's `blocked`
also reports. Only the main window writes `uiStore`.

## Authoritative Code Window routing

`cross:code-window-request` carries an ID, observed authority/revision/session,
project ID, client instance ID, and a typed tag/edit/commit/cancel/snapshot/ready/closed action.
`cross:code-window-state` carries authority start time, mode revision, snapshot
sequence, connected client instance ID, project ID/directory, session draft/error, edit mode, pending IDs, and
`targetQualifiers` — the qualifiers of the annotation a qualifier button would act on, which the standalone
window mirrors to light the same qualifier buttons — and `targetCodes`, that
annotation's category, subcategory and label, by which it shows the same linked
qualifier buttons and headers (see [Code Window](./code-window.md#linked-codes)).
`useCodeWindowAuthority` mounts in MainWindow, including when the workspace is
closed; `useCodeWindowMirror` mounts only in the standalone Code Window.

The standalone window waits for snapshot/ready acknowledgement and sends all
Tag clicks and shortcuts through the main window. Mismatched revisions or
session identities are rejected and refreshed, never interpreted as recording.
Normal toggles serialize their mutations and capture the main playback frame
when the request arrives. Candidate selection does not access recording pending.
The mirror ignores older sequences and authorities, including on reconnect.
Closing reports an action fenced by client instance ID so an old native window
cannot cancel a newly connected window. Native destruction clears availability.
The close handler awaits notification emission before Tauri's automatic destroy;
the Code Window capability explicitly grants `core:window:allow-destroy`.
Queued recording checks the project epoch before and after each awaited write;
layout refreshes reject old projects, superseded requests, and intervening local edits.

Retag/Undo/Redo emit `cross:annotation-changed` from Rust only after a changed
transaction commits. MainWindow filters project ID **and directory** before
loading annotations; project epochs also fence late loads and mutation results.
No-op, failed, and draft replacements emit no committed-data event.
