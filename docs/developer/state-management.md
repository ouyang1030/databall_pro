# State Management

Three-layer "onion" architecture for state management.

## The Three Layers

```
┌─────────────────────────────────────┐
│           useState                  │  ← Component UI State
│  ┌─────────────────────────────────┐│
│  │          Zustand                ││  ← Global UI State
│  │  ┌─────────────────────────────┐││
│  │  │      TanStack Query         │││  ← Persistent Data
│  │  └─────────────────────────────┘││
│  └─────────────────────────────────┘│
└─────────────────────────────────────┘
```

### Layer 1: TanStack Query (Persistent Data)

Use for data that:

- Comes from Tauri backend (file system, external APIs)
- Benefits from caching and automatic refetching
- Has loading, error, and success states

```typescript
const { data, isLoading, error } = useQuery({
  queryKey: ['user', userId],
  queryFn: () => commands.getUser({ userId }),
  enabled: !!userId,
})
```

See [error-handling.md](./error-handling.md) for retry configuration and error display patterns.

### Layer 2: Zustand (Global UI State)

Use for transient global state:

- Panel visibility, layout state
- Playback state (current frame, playing/paused)
- Annotation management
- Code Window button layout and shortcuts

See [Store Catalog](#store-catalog) below for all stores.

### Layer 3: useState (Component State)

Use for state that:

- Only affects UI presentation
- Is derived from props or global state
- Is tightly coupled to component lifecycle

```typescript
const [isDropdownOpen, setIsDropdownOpen] = useState(false)
const [windowWidth, setWindowWidth] = useState(window.innerWidth)
```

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
{sidebarVisible ? <ResizablePanel /> : null}

// ✅ GOOD: CSS visibility preserves component tree
<ResizablePanel className={sidebarVisible ? '' : 'hidden'} />
```

### React Compiler (Automatic Memoization)

This app uses React Compiler which automatically handles memoization. You do **not** need to manually add:

- `useMemo` for computed values
- `useCallback` for function references
- `React.memo` for components

**Note:** The `getState()` pattern is still critical - it avoids store subscriptions, not memoization.

## Store Catalog

### `useUIStore` (`src/store/ui-store.ts`)

Global UI visibility state — dialogs, panels, modes.

| State                | Type             | Purpose                       |
| -------------------- | ---------------- | ----------------------------- |
| `commandPaletteOpen` | `boolean`        | Command palette visibility    |
| `preferencesOpen`    | `boolean`        | Preferences dialog visibility |
| `aboutOpen`          | `boolean`        | About dialog visibility       |
| `codeWindowOpen`     | `boolean`        | Code Window open state        |
| `lastQuickPaneEntry` | `string \| null` | Last quick pane input         |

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

| State                                                             | Type                      | Purpose                                                    |
| ----------------------------------------------------------------- | ------------------------- | ---------------------------------------------------------- |
| `frames`                                                          | `TrackingFrame[]`         | All tracking data frames (sorted by timestamp)             |
| `gaps`                                                            | `GapInterval[]`           | Detected data gaps                                         |
| `hasData`                                                         | `boolean`                 | Whether tracking data is loaded                            |
| `syncOffset`                                                      | `number`                  | Sync offset in seconds                                     |
| `driftRate`                                                       | `number`                  | Drift rate (default 1.0)                                   |
| `pitchFlipped`                                                    | `boolean`                 | 180° flip of the 2D pitch view                             |
| `showConvexHull` / `showVoronoi` / `showTrails` / `showFormation` | `boolean`                 | Tactical overlay toggles                                   |
| `formationWindowSec`                                              | `number`                  | Sliding detection window centered on playhead (0 = all)    |
| `formationResult`                                                 | `FormationResult \| null` | Latest per-team detected formation (label, lines, anchors) |
| `aiTracking`                                                      | `object`                  | AI sidecar runtime state and FIFO queue                    |

**Key actions:** `importTrackingData`, `loadTrackingData`, `ensureWindowFor`, `saveSyncParams`, `alignToCurrentVideoTime`, `getFrameAtTime`

`frames` holds only the resident tracking windows, never a whole match.
`getFrameAtTime` is the single playback entry point: it interpolates from the
resident frames and kicks off `ensureWindowFor` so the window stays ahead of the
playhead. Match-level values come from `extent`, and whole-match aggregates come
from provider commands — see
[Tracking Data → Windowed tracking reads](./tracking-data.md#windowed-tracking-reads).

**Overlay actions:** `setShowConvexHull`, `setShowVoronoi`, `setShowTrails`, `setShowFormation`, `setFormationWindowSec`, `recomputeFormation` (re-runs detection over the window centered on the current playhead — see [Tracking Data → Formation Detection](./tracking-data.md#4-formation-detection))

**AI sidecar actions:** `detectAICapability`, `startAITracking`,
`cancelAITracking`, `loadAITrackingQueue`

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

## Multi-Window Store Considerations

**Zustand stores are NOT shared across Tauri windows.** Each window runs in its own JavaScript context with its own store instances.

To keep state synchronized between windows:

1. **Main Window → Code Window**: `emitPlaybackSync()` broadcasts `currentFrame` + `isPlaying`
2. **Code Window → Main Window**: `emitAnnotationChanged()` triggers annotation reload; `emitLayoutChanged()` triggers shortcut rebuild
3. **Code Window → Main Window**: `emitTogglePlayback()` and `emitStepFrame()` for playback control

See `src/lib/cross-window-sync.ts` for the event definitions.

## Adding a New Store

1. Create store file in `src/shared/stores/`
2. Follow the pattern with `devtools` middleware
3. Add no-destructure rule to `.ast-grep/rules/zustand/no-destructure.yml`

```yaml
rule:
  any:
    - pattern: const { $$$PROPS } = useUIStore($$$ARGS)
    - pattern: const { $$$PROPS } = useNewStore($$$ARGS) # Add new store
```
