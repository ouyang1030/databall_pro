# Cross-Window Sync

Multi-window event system for communication between the Main Window and Code Window.

## Overview

Tauri windows run in separate JavaScript contexts — they cannot share React state, Zustand stores, or variables directly. All cross-window communication uses Tauri's global event system (`emit` / `listen` from `@tauri-apps/api/event`).

**Implementation:** `src/lib/cross-window-sync.ts`

## Event Catalog

| Event Name                 | Direction          | Payload                                  | Purpose                         |
| -------------------------- | ------------------ | ---------------------------------------- | ------------------------------- |
| `cross:playback-sync`      | Main → Code Window | `{ currentFrame, isPlaying }`            | Broadcast playback state        |
| `cross:toggle-playback`    | Code Window → Main | (none)                                   | Request play/pause toggle       |
| `cross:step-frame`         | Code Window → Main | `{ direction: 'forward' \| 'backward' }` | Request frame step              |
| `cross:annotation-changed` | Code Window → Main | `{ projectDir, projectId }`              | Notify annotation created/ended |
| `cross:layout-changed`     | Code Window → Main | `{ projectDir }`                         | Notify button layout changed    |

## API

### Emitters (fire and forget)

```typescript
emitPlaybackSync({ currentFrame: 42, isPlaying: true })
emitTogglePlayback()
emitStepFrame('forward')
emitAnnotationChanged({ projectDir: '/path', projectId: 'abc' })
emitLayoutChanged({ projectDir: '/path' })
```

### Listeners (return unlisten function)

```typescript
const unlisten = await onPlaybackSync(({ currentFrame, isPlaying }) => { ... })
const unlisten = await onTogglePlayback(() => { ... })
const unlisten = await onStepFrame((direction) => { ... })
const unlisten = await onAnnotationChanged(({ projectDir, projectId }) => { ... })
const unlisten = await onLayoutChanged(({ projectDir }) => { ... })
```

## Listener Cleanup Pattern

All listeners return `Promise<UnlistenFn>`. Since `listen()` is async, the component may unmount before the promise resolves. Use the **cancelled flag pattern**:

```typescript
useEffect(() => {
  let unlisten: (() => void) | null = null
  let cancelled = false

  onSomeEvent(payload => {
    // Handle event
  })
    .then(fn => {
      if (cancelled)
        fn() // Already unmounted — immediately unsubscribe
      else unlisten = fn // Normal case — save for cleanup
    })
    .catch(() => {}) // Swallow errors during shutdown

  return () => {
    cancelled = true
    unlisten?.()
  }
}, [])
```

**Why `.catch(() => {})`?** During app shutdown, the Tauri event system may reject. Swallowing prevents unhandled rejection warnings.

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

### Annotation Flow (Code Window → Main)

```
CodeWindowPanel: button click
  → annotationStore.addAnnotation()
  → emitAnnotationChanged({ projectDir, projectId })
    → Tauri global event
      → MainWindow: onAnnotationChanged listener
        → annotationStore.loadAnnotations()
```

## Adding a New Event

1. Add event constant: `const MY_EVENT = 'cross:my-event'`
2. Add payload interface (if needed)
3. Add emitter function: `export function emitMyEvent(payload) { emit(MY_EVENT, payload) }`
4. Add listener function: `export function onMyEvent(callback) { return listen(MY_EVENT, ...) }`
5. Wire up emitter in the sending window's component
6. Wire up listener in the receiving window's component with cancelled flag pattern
7. Add tests in `src/lib/cross-window-sync.test.ts`
