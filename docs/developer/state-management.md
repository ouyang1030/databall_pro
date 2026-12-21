# State Management

How this app holds state, and where each piece lives.

## The Layers

```
┌─────────────────────────────────────────────────────────┐
│  useState                            one component      │
│  ┌───────────────────────────────────────────────────┐  │
│  │  Zustand                 everything shared,       │  │
│  │                          persistent included      │  │
│  │  ┌─────────────────────────────────────────────┐  │  │
│  │  │  TanStack Query        preferences only     │  │  │
│  │  └─────────────────────────────────────────────┘  │  │
│  └───────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────┘
```

### Zustand — global state, persistent data included

The working layer. A store owns a domain, calls `commands.*` itself, and
refreshes when the app's own events say the underlying data moved
(`src/lib/cross-window-sync.ts`, plus the Rust-emitted events listed in
[tauri-commands.md](./tauri-commands.md)).

That covers panel visibility and playback position, and equally the
project, its annotations, its tracking data and its calibration — anything
that outlives a component or crosses a window.

```typescript
// A store loads and persists its own domain.
const result = await commands.loadAnnotations(projectPath)
if (result.status === 'ok') set({ annotations: result.data })
```

### TanStack Query — preferences only

One module uses it: `src/services/preferences.ts`. Preferences fit it — small,
app-global, read at startup, written rarely, no window-to-window invalidation
to arrange.

Nothing else does, and adding more is a decision, not a default. The rest of
this app's persistent data is project-scoped, arrives by event and is shared
across windows; a `useQuery` over it would sit beside the store that already
owns that data, and the two caches would go stale against each other. If you
are adding something genuinely preference-shaped, follow `preferences.ts`;
otherwise it belongs in a store.

(The docs used to describe TanStack Query as the home for all persistent data.
The code never went that way, and the doc was the one being enforced on new
work — so this now describes what is actually here.)

### useState — one component

State that only affects presentation, is derived from props or global state, or
is tightly coupled to a component's lifecycle.

```typescript
const [isDropdownOpen, setIsDropdownOpen] = useState(false)
const [windowWidth, setWindowWidth] = useState(window.innerWidth)
```

Timeline overlap detection is a local display setting owned by `TimelinePanel`
and passed to its controls as props. The toggle resets on project identity
changes; overlap intervals are derived from committed `annotationStore` data,
not persisted or copied into another store. Playback updates and row grouping
do not require recomputing the frame intersections.

Tag replacement has a different scope: its draft is shared with Code Window,
so `annotationRetagStore` owns that transient session and the main window
coordinates its standalone mirror. Only committing the draft changes the
annotation store. See [Code Window](./code-window.md#timeline-tag-replacement).

## Where a Store Lives

| Used by               | Path                                           |
| --------------------- | ---------------------------------------------- |
| More than one feature | `src/shared/stores/<name>Store.ts`             |
| Exactly one feature   | `src/features/<feature>/stores/<name>Store.ts` |

There is no third place. `src/store/` used to be one — it held `ui-store.ts`
and `live-store.ts` while seven equally cross-cutting stores sat in
`src/shared/stores/`, with nothing to tell you which directory to look in.
Both moved; the directory is gone.

A store that grows a second consumer outside its feature moves up to
`shared/stores/`. One that loses all but one moves down.

## Performance Patterns (Critical)

### The `getState()` Pattern

**Problem**: Subscribing to store data in callbacks causes render cascades.

**Solution**: Use `getState()` for callbacks that need current state.

```typescript
// ❌ BAD: Causes render cascade on every store change
const { currentFile, isDirty, saveFile } = useEditorStore()

const handleSave = useCallback(() => {
  if (currentFile && isDirty) {
    void saveFile()
  }
}, [currentFile, isDirty, saveFile]) // Re-creates on every change!

// ✅ GOOD: No cascade, stable callback
const handleSave = useCallback(() => {
  const { currentFile, isDirty, saveFile } = useEditorStore.getState()
  if (currentFile && isDirty) {
    void saveFile()
  }
}, []) // Stable dependency array
```

**When to use `getState()`:**

- In `useCallback` dependencies when you need current state but don't want re-renders
- In event handlers for accessing latest state without subscriptions
- In `useEffect` with empty deps when you need current state on mount only
- In async operations when state might change during execution

### Store Subscription Optimization

```typescript
// ❌ BAD: Object destructuring subscribes to entire store
const { currentFile } = useEditorStore()

// ✅ GOOD: Selector only re-renders when this specific value changes
const currentFile = useEditorStore(state => state.currentFile)

// ✅ GOOD: Derived selector for minimal re-renders
const hasCurrentFile = useEditorStore(state => !!state.currentFile)
const currentFileName = useEditorStore(state => state.currentFile?.name)
```

### CSS Visibility vs Conditional Rendering

For stateful UI components (like `react-resizable-panels`), use CSS visibility:

```typescript
// ❌ BAD: Conditional rendering breaks stateful components
{pitchVisible ? <ResizablePanel /> : null}

// ✅ GOOD: let the panel collapse itself — WorkspaceLayout drives the
// ImperativePanelHandle from `uiStore.pitchPanelCollapsed`
<ResizablePanel ref={pitchRef} collapsible collapsedSize={0} />
```

### React Compiler (Automatic Memoization)

This app uses React Compiler which automatically handles memoization. You do **not** need to manually add:

- `useMemo` for computed values
- `useCallback` for function references
- `React.memo` for components

**Note:** The `getState()` pattern is still critical - it avoids store subscriptions, not memoization.

## Store Catalog

### `useUIStore` (`src/shared/stores/uiStore.ts`)

Global UI visibility state — dialogs, panels, modes.

| State                   | Type                                   | Purpose                                                |
| ----------------------- | -------------------------------------- | ------------------------------------------------------ |
| `commandPaletteOpen`    | `boolean`                              | Command palette visibility                             |
| `preferencesOpen`       | `boolean`                              | Preferences dialog visibility                          |
| `aboutOpen`             | `boolean`                              | About dialog visibility                                |
| `codeWindowOpen`        | `boolean`                              | Code Window open state                                 |
| `codeWindowEmbedded`    | `boolean`                              | Code Window embedded in Pitch; persisted               |
| `timelineFifaFilters`   | `Record<string, TimelineFifaFilter>`   | Timeline FIFA row filter by project id; persisted      |
| `timelineFilters`       | `Record<string, TimelineFilter>`       | What narrows the Timeline by project id; persisted     |
| `timelineGroupingModes` | `Record<string, TimelineGroupingMode>` | Timeline Category/Subcategory by project id; persisted |

Persisted (`partialize`): `codeWindowEmbedded` and the Timeline choices by
project. Rehydration accepts only a boolean placement flag and well-formed
Timeline choices, and keeps temporary UI state at its startup defaults.
Only the main window writes this storage; auxiliary windows can read it but
their temporary UI changes cannot overwrite the main window's saved choice.
The flag is app-wide, stored under `ui-store`, and synchronously hydrated before
the workspace renders. `PitchPanel` reads it to restore the embedded layout when
a project opens. Successful detaching saves `false`; opening failures restore
the previous placement. See [Code Window](./code-window.md#window-placement-and-closing).

### `useProjectStore` (`src/shared/stores/projectStore.ts`)

Current project and recent projects. Uses `persist` middleware for cross-session persistence.

| State                   | Type                      | Purpose                                                     |
| ----------------------- | ------------------------- | ----------------------------------------------------------- |
| `currentProject`        | `Project \| null`         | Active project metadata                                     |
| `recentProjects`        | `RecentProject[]`         | Recent project list (max 5)                                 |
| `newProjectDialogOpen`  | `boolean`                 | New project dialog state                                    |
| `pitchFlippedByProject` | `Record<string, boolean>` | Per-project 2D pitch flip preference, keyed by `projectDir` |

Persisted (`partialize`): `recentProjects`, `pitchFlippedByProject`. The flip map is keyed by `projectDir` (the project `id` is `"p1"` in every project DB, so it cannot be the key); `trackingStore.setPitchFlipped` writes to it and `initFromProject` restores it on open.

### `usePlaybackStore` (`src/shared/stores/playbackStore.ts`)

Single source of truth for video playback state.

| State           | Type             | Purpose                          |
| --------------- | ---------------- | -------------------------------- |
| `currentFrame`  | `number`         | Current video frame number       |
| `isPlaying`     | `boolean`        | Playing/paused state             |
| `playbackSpeed` | `number`         | Playback speed (0.25–2x)         |
| `duration`      | `number`         | Video duration in seconds        |
| `fps`           | `number`         | Video FPS                        |
| `totalFrames`   | `number`         | Total frame count                |
| `filename`      | `string \| null` | Video filename                   |
| `isVideoLoaded` | `boolean`        | Video loaded state               |
| `seekTrigger`   | `object \| null` | Seek request (frame + timestamp) |

**Key actions:** `setCurrentFrame`, `seekToFrame`, `stepForward`, `stepBackward`, `setPlaying`

### `useAnnotationStore` (`src/shared/stores/annotationStore.ts`)

Annotation CRUD operations backed by SQLite via Tauri commands.

| State                  | Type             | Purpose                             |
| ---------------------- | ---------------- | ----------------------------------- |
| `annotations`          | `Annotation[]`   | All annotations for current project |
| `selectedAnnotationId` | `string \| null` | Currently selected annotation       |
| `isLoading`            | `boolean`        | Loading state                       |
| `error`                | `string \| null` | Error message                       |

**Key actions:** `loadAnnotations`, `addAnnotation`, `updateAnnotation`, `deleteAnnotation`, `generateClipForAnnotation`

### `useCodeWindowStore` (`src/shared/stores/codeWindowStore.ts`)

Code Window button layout and keyboard shortcut mapping. This is the **unified data model** — all annotation categories, labels, and shortcuts come from `CodeButton[]`.

| State                 | Type                         | Purpose                                 |
| --------------------- | ---------------------------- | --------------------------------------- |
| `layout`              | `CodeWindowLayout \| null`   | Button layout (version + buttons array) |
| `isEditMode`          | `boolean`                    | Edit vs Use mode                        |
| `selectedButtonId`    | `string \| null`             | Selected button (edit mode)             |
| `pendingButtonId`     | `string \| null`             | Button currently "recording"            |
| `pendingAnnotationId` | `string \| null`             | In-progress annotation ID               |
| `shortcuts`           | `Record<string, CodeButton>` | Key → button mapping                    |
| `isDirty`             | `boolean`                    | Unsaved changes flag                    |

**Key actions:** `loadLayout`, `saveLayout`, `addButton`, `updateButton`, `deleteButton`, `mapShortcuts`

**Shortcut mapping:** `mapShortcuts()` is called after any layout change. It builds a `Record<string, CodeButton>` from buttons that have `shortcut` assigned, enabling O(1) lookup in keyboard handlers.

### `useTrackingStore` (`src/shared/stores/trackingStore.ts`)

Tracking data cache and sync parameters.

| State                                                             | Type                      | Purpose                                                                          |
| ----------------------------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------- |
| `frames`                                                          | `TrackingFrame[]`         | All tracking data frames (sorted by timestamp)                                   |
| `gaps`                                                            | `GapInterval[]`           | Detected data gaps                                                               |
| `hasData`                                                         | `boolean`                 | Whether tracking data is loaded                                                  |
| `syncOffset`                                                      | `number`                  | Sync offset in seconds                                                           |
| `driftRate`                                                       | `number`                  | Drift rate (default 1.0)                                                         |
| `pitchFlipped`                                                    | `boolean`                 | 180° flip of the 2D pitch view                                                   |
| `showConvexHull` / `showVoronoi` / `showTrails` / `showFormation` | `boolean`                 | Tactical overlay toggles                                                         |
| `formationWindowSec`                                              | `number`                  | Sliding detection window centered on playhead (`10` / `20` / `30` / `60` s)      |
| `formationPhaseMode`                                              | `FormationPhaseMode`      | Possession phase filter (`auto` / `in_possession` / `out_of_possession` / `all`) |
| `showFormationAnchors`                                            | `boolean`                 | Whether to render window-averaged 2D role slot rings                             |
| `formationResult`                                                 | `FormationResult \| null` | Latest per-team detected formation (label, phase, anchors)                       |
| `aiTracking`                                                      | `object`                  | AI sidecar runtime state and FIFO queue                                          |

**Key actions:** `importTrackingData`, `loadTrackingData`, `ensureWindowFor`, `saveSyncParams`, `alignToCurrentVideoTime`, `getFrameAtTime`

`frames` holds only the resident tracking windows, never a whole match.
`getFrameAtTime` is the single playback entry point: it interpolates from the
resident frames and kicks off `ensureWindowFor` so the window stays ahead of the
playhead. Match-level values come from `extent`, and whole-match aggregates come
from provider commands — see
[Tracking Data → Windowed tracking reads](./tracking-data.md#windowed-tracking-reads).

**Overlay actions:** `setShowConvexHull`, `setShowVoronoi`, `setShowTrails`, `setShowFormation`, `setFormationWindowSec`, `setFormationPhaseMode`, `setShowFormationAnchors`, `recomputeFormation` (re-runs live detection over the window centered on the playhead), `detectFormationAt` (the same detection without changing `formationResult`, used by MP4 export — see [Tracking Data → Formation Detection](./tracking-data.md#4-formation-detection))

**AI sidecar actions:** `startAITracking`, `cancelAITracking`,
`loadAITrackingQueue`

**Sync formula:** `T_data = T_video × driftRate + syncOffset`

`getFrameAtTime(videoTimestamp)` converts video time to data time and returns the interpolated frame using configurable smoothing windows.

### `useUndoStore` (`src/shared/stores/undoStore.ts`)

Command-based undo/redo stack for annotation operations.

| State     | Type        | Purpose              |
| --------- | ----------- | -------------------- |
| `past`    | `Command[]` | Undo stack           |
| `future`  | `Command[]` | Redo stack           |
| `canUndo` | `boolean`   | Has undoable actions |
| `canRedo` | `boolean`   | Has redoable actions |

**Key actions:** `pushCommand`, `undo`, `redo`, `clear`

### `useLiveStore` (`src/shared/stores/liveStore.ts`)

Live-capture session state — what the capture dialog started and what the video
panel plays back.

| State           | Type                    | Purpose                                 |
| --------------- | ----------------------- | --------------------------------------- |
| `status`        | `CaptureStatus`         | idle / starting / recording / …         |
| `hlsUrl`        | `string \| null`        | Local playlist for the DVR view         |
| `recordingPath` | `string \| null`        | Segment being written                   |
| `captureSource` | `CaptureSource \| null` | Device or network source, for reconnect |
| `syncDelay`     | `number`                | Playback offset behind live             |

**Key actions:** `setStatus`, `setSession`, `setCaptureSource`, `reset`

`status` is the frontend's own view; Rust's `CaptureStatus` is not queried. A
reconnect passes `recordingPath` back to `start_live_capture`, which records
the session's next segment (see [FFmpeg runtime](./ffmpeg-runtime.md)).

### `useVfxStore` (`src/shared/stores/vfxStore.ts`)

Telestration effects for the open clip — effects, freeze holds, the selected
drawing tool, in-progress drafts, defaults and undo history. Shared by the
`vfx` and `telestration` features; persisted per clip by
`useVfxPersistence`. See [Telestration VFX](./telestration-vfx.md) and
[Telestration Holds](./telestration-holds.md).

### `useVfxToolStore` (`src/shared/stores/vfxToolStore.ts`)

Display toggles for the telestration overlay: detection boxes and field lines.

## Multi-Window Store Considerations

**Zustand stores are NOT shared across Tauri windows.** Each window runs in its own JavaScript context with its own store instances.

To keep state synchronized between windows:

1. **Main Window → Code Window**: `emitPlaybackSync()` broadcasts `currentFrame` + `isPlaying`
2. **Code Window → Main Window**: `emitAnnotationChanged()` triggers annotation reload; `emitLayoutChanged()` triggers shortcut rebuild
3. **Code Window → Main Window**: `emitTogglePlayback()` and `emitStepFrame()` for playback control

See `src/lib/cross-window-sync.ts` for the event definitions.

## Adding a New Store

1. Create the store file where [Where a Store Lives](#where-a-store-lives) puts
   it — `src/shared/stores/<name>Store.ts` when more than one feature uses it, or
   `src/features/<feature>/stores/<name>Store.ts` when scoped to one feature.
2. Name the hook `use<Name>Store` — the `ast-grep` rules (`no-destructure-zustand`
   and `no-store-subscription-in-lib`) match `^use[A-Z][A-Za-z]*Store$` automatically.
