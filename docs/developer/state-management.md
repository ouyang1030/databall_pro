# State Management

## Which layer

| Layer          | For                                                         |
| -------------- | ----------------------------------------------------------- |
| `useState`     | One component: an open menu, a value derived from its props |
| Zustand        | Everything shared, the project's data included              |
| TanStack Query | The preferences only (`src/services/preferences.ts`)        |

A store owns its data. It calls `commands.*`, keeps the result, and loads again when an
[event from Rust](./tauri-commands.md#events-from-rust) or from
[another window](./cross-window-sync.md) says that the data changed.

Do not add `useQuery` for project data. A query cache beside the store that owns the
data would show old values, because project data changes by event and in several
windows.

## Where a store lives

| Used by               | Path                                           |
| --------------------- | ---------------------------------------------- |
| More than one feature | `src/shared/stores/<name>Store.ts`             |
| One feature           | `src/features/<feature>/stores/<name>Store.ts` |

Move a store when this changes. Name the hook `use<Name>Store`: the `ast-grep` rules
look for that name.

## Read a store

Components subscribe with a selector. Handlers, effects and everything in `src/lib/`
use `getState()`, which reads the current value without a subscription.

```typescript
// ❌ Subscribes to the whole store (refused by ast-grep)
const { currentFrame } = usePlaybackStore()

// ✅ Renders again only when this value changes
const currentFrame = usePlaybackStore(state => state.currentFrame)

// ✅ In a handler
const handleDelete = () => {
  const { selectedAnnotationId } = useAnnotationStore.getState()
}
```

The React Compiler memoizes for you. Add `useMemo`, `useCallback` or `React.memo` only
to keep an effect's dependency the same. It does not replace `getState()`: a
subscription still renders.

Work that waits for Rust can end after the user opened another project. Take
`captureProjectGuard()` (`projectStore.ts`) before the call and check it before you
store the result.

A component that keeps state of its own, such as a resizable panel, stays mounted.
Collapse it, as `WorkspaceLayout` does, instead of removing it.

## Stores

| Store                                   | Holds                                                                                          | Saved in                                        |
| --------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `useUIStore`                            | Open dialogs and panels, where the Code Window sits, the Timeline's filter and rows by project | `localStorage`, without the dialogs and panels  |
| `useProjectStore`                       | The open project, five recent ones, whether a project's pitch is turned                        | `localStorage`: recent projects, turned pitches |
| `usePlaybackStore`                      | Frame, speed, facts about the video, requests to seek and play                                 | No                                              |
| `useAnnotationStore`                    | The project's annotations and the selection                                                    | `project.sqlite`                                |
| `useUndoStore`                          | Undo and redo of annotation changes                                                            | No                                              |
| `useCodeWindowStore`                    | Button layout with its own undo, shortcuts, the running recording                              | `code-window.json`: the layout                  |
| `useAnnotationRetagStore`               | A tag change in progress on the [Timeline](./code-window.md#timeline-tag-replacement)          | No                                              |
| `useCodeWindowBridgeStore`              | In the standalone Code Window: the main window's last state                                    | No                                              |
| `useTrackingStore`                      | Tracking frames around the playhead, sync, Pitch overlays, the AI tracking job                 | `project.sqlite`: offset and drift              |
| `useCalibrationStore`                   | The clip's calibration and its point editor                                                    | `project.sqlite`: the calibration               |
| `useLiveStore`                          | The live capture                                                                               | No                                              |
| `useVfxStore`                           | The open clip's drawings and freeze frames, the chosen tool                                    | `project.sqlite`, by `useVfxPersistence`        |
| `useVfxToolStore`                       | Whether Telestration shows player boxes and pitch lines                                        | No                                              |
| `useQualifierMatrixStore` (`timeline/`) | What the Timeline hands to the Matrix window                                                   | No                                              |
| `useClipPlaylistStore` (`timeline/`)    | The clips that a number in the Matrix plays                                                    | No                                              |
| `usePitchExportStore` (`pitch/`)        | Length and frame rate of the animation export                                                  | `localStorage`                                  |

- **`useUIStore`**: only the main window writes its `localStorage` entry, so that another
  window's dialogs do not overwrite the user's choices. Stored values that are not
  well-formed are ignored.
- **`useProjectStore`** keys the turned pitches by `projectDir`, `useUIStore` keys its
  Timeline choices by project id.
- **`useLiveStore`**: `status` is the frontend's own view (`idle`, `starting`, `running`,
  `stopping`, `error`, `reconnecting`). Nobody asks Rust for it. To reconnect, the
  player passes `recordingPath` back to `start_live_capture`, which records the next
  part of the same session.

### `useTrackingStore`

`frames` holds only the tracking windows in memory, never a whole match. Use `extent`
for questions about the match, and a provider command for sums over it. See
[windowed tracking reads](./tracking-data.md#windowed-tracking-reads).

During playback, read positions with `getFrameAtTime(videoTime)` only. It converts to
data time (`video time × driftRate + syncOffset`), interpolates, smooths, and loads the
next window ahead of the playhead.
