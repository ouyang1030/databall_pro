# Tauri Commands (tauri-specta)

Type-safe Tauri command bindings using [tauri-specta](https://github.com/specta-rs/tauri-specta).

## Overview

This app uses tauri-specta to generate TypeScript bindings from Rust commands, providing:

- **Compile-time type checking** - TypeScript catches errors before runtime
- **Auto-generated types** - No manual sync between Rust and TypeScript
- **IDE autocomplete** - Full IntelliSense for command names, parameters, and return types
- **Safe refactoring** - Rename commands safely across the stack

## Usage

### Calling Commands

```typescript
import { commands, type AppPreferences } from '@/lib/tauri-bindings'

// Commands return Result types for error handling
const result = await commands.loadPreferences()

if (result.status === 'ok') {
  console.log(result.data.theme) // Type-safe access
} else {
  console.error(result.error) // Type-safe error
}
```

### Result Type Pattern

Commands that can fail return a `Result<T, E>` type:

```typescript
type Result<T, E> = { status: 'ok'; data: T } | { status: 'error'; error: E }
```

See [error-handling.md](./error-handling.md) for comprehensive error handling patterns including structured error types, retry logic, and user feedback.

Handle both cases:

```typescript
const result = await commands.savePreferences({ theme: 'dark' })

if (result.status === 'error') {
  toast.error('Failed to save', { description: result.error })
  return
}

// result.data is available here
toast.success('Saved!')
```

### unwrapResult Helper

For cases where you want errors to propagate (throw) rather than handle them inline, use the `unwrapResult` helper:

```typescript
import { commands, unwrapResult } from '@/lib/tauri-bindings'

// Throws on error, returns data on success
const preferences = unwrapResult(await commands.loadPreferences())
```

**When to use each pattern:**

| Pattern          | Use When                                                        |
| ---------------- | --------------------------------------------------------------- |
| `unwrapResult`   | TanStack Query functions, errors should propagate to a boundary |
| Manual `if/else` | Event handlers, need explicit error handling (toasts, UI state) |

**TanStack Query example** (preferred pattern for data fetching):

```typescript
import { useQuery } from '@tanstack/react-query'
import { commands, unwrapResult } from '@/lib/tauri-bindings'

const { data, error } = useQuery({
  queryKey: ['preferences'],
  queryFn: async () => unwrapResult(await commands.loadPreferences()),
})
// TanStack Query handles the thrown error automatically
```

**Event handler example** (explicit error handling):

```typescript
const handleSave = async () => {
  const result = await commands.savePreferences(preferences)
  if (result.status === 'error') {
    toast.error('Failed to save', { description: result.error })
    return
  }
  toast.success('Preferences saved!')
}
```

## Adding New Commands

### 1. Define the Rust command

```rust
// src-tauri/src/lib.rs

#[tauri::command]
#[specta::specta]  // Add this attribute
pub async fn my_new_command(arg: String) -> Result<MyType, String> {
    // implementation
}
```

### 2. Add Type derive to structs

```rust
use specta::Type;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct MyType {
    pub field: String,
}
```

### 3. Register in bindings.rs

```rust
// src-tauri/src/bindings.rs

pub fn generate_bindings() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new().commands(collect_commands![
        // ... existing commands
        crate::my_new_command,  // Add here
    ])
}
```

Also add a first-party UI command to
`src-tauri/permissions/first-party-commands.toml` under `commands.allow`.
The registered-command/permission test enforces that list. Registration alone
produces typed bindings but the command will still be rejected by Tauri at
runtime without its ACL grant. Keep remote Web Player commands in their separate
permission set.

### 4. Regenerate TypeScript bindings

```bash
npm run rust:bindings
```

This runs `cargo test export_bindings -- --ignored` which generates `src/lib/bindings.ts`.

### 5. Use in frontend

```typescript
import { commands, type MyType } from '@/lib/tauri-bindings'

const result = await commands.myNewCommand('arg')
```

### 6. Commit both files

Always commit:

- Rust changes (`src-tauri/src/lib.rs`, `src-tauri/src/bindings.rs`)
- Generated TypeScript (`src/lib/bindings.ts`)

## Threading: where a command body runs

Tauri v2 decides this from the signature, and the two answers are opposites:

> Async commands are executed on a separate async task using `async_runtime::spawn`.
> Commands without the async keyword are executed on the main thread unless defined
> with `#[tauri::command(async)]`.
> — [Tauri v2 command docs](https://v2.tauri.app/develop/calling-rust/)

So a **non-async command blocks the UI thread**, and an **async command whose body
blocks parks a tokio worker** for its whole duration. Neither is where a DuckDB
query belongs: enough concurrent ones (two analysis dialogs opened during playback,
say) and other commands and `emit` calls queue behind them, producing
unresponsiveness with no error to trace.

### The rule

**A command body that can take longer than a few milliseconds is `async fn` and
hands its work to `commands::blocking`.** That covers:

- every DuckDB query (their cost scales with match length),
- reads and writes over a whole match's rows in SQLite — exports, imports,
- FFmpeg invocations and other `Command::output()` calls,
- model inference and frame decoding.

```rust
use crate::commands::blocking;

#[tauri::command]
#[specta::specta]
pub async fn load_tracked_players(
    app: AppHandle,
    project_id: String,
) -> AppResult<Vec<TrackedPlayer>> {
    blocking::with(app, move |db: &DuckDb| db.tracked_players(&project_id)).await
}
```

Take `AppHandle` rather than `State<'_, T>`: a `State` borrows the invocation and
cannot cross into the blocking closure, so the state is resolved on the blocking
thread instead (`blocking::with` does this for one state; `blocking::run` hands you
the handle for several). `Window` and `AppHandle` are both `Send`, so progress
`emit`s work unchanged from the blocking thread.

### What may stay inline

- A single-row SQLite read or write (preferences, one annotation, project
  metadata): bounded work, no dependence on match length.
- Pure computation on arguments already in memory (validation, geometry checks).
- Commands that **must** run on the main thread — window creation, menu and panel
  manipulation, anything touching the webview. These stay non-async deliberately;
  `code_window.rs`'s window management is the example.

If you are unsure which side a new command falls on, the question to answer is
"can this take a second on a 90-minute match?" If yes, it hands off.

### The rule is enforced

`.ast-grep/rules/rust/no-db-state-in-async-command.yml` fails `check:all` if a
`#[tauri::command] async fn` takes a `State<'_, DuckDb>` or
`State<'_, SqliteDb>`. Take `AppHandle` instead and let `blocking::with`
resolve the state on the blocking thread.

There are no exceptions in the tree today, deliberately: one command did a
single indexed row read that would have been defensible inline, and it goes
through the handoff anyway so that the rule has nothing to remember. The rule
has its own tests under `.ast-grep/test/`, including a fully-qualified
`tauri::State<'_, crate::db::SqliteDb>` — which is how the last offender
avoided a grep for the short form.

## File Structure

```
src-tauri/src/
├── lib.rs              # Commands with #[specta::specta]
├── bindings.rs         # Command registration + export test
└── Cargo.toml          # specta, tauri-specta dependencies

src/lib/
├── bindings.ts         # Generated (DO NOT EDIT)
└── tauri-bindings.ts   # Re-exports with project conventions
```

## Known Limitations

### serde_json::Value becomes JsonValue/unknown

A command taking `serde_json::Value` gets `JsonValue`-typed parameters:

```typescript
type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | Partial<{ [key in string]: JsonValue }>
```

Cast when needed:

```typescript
await commands.someCommandTakingJson(data as JsonValue)
```

### Bindings generated at runtime

TypeScript bindings are generated when the app runs in debug mode, or via:

```bash
npm run rust:bindings
```

This must be run after changing Rust commands.

## Testing

Mock the commands in tests:

```typescript
// src/test/setup.ts
vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    loadPreferences: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: { theme: 'system' } }),
    savePreferences: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
    // ... other commands
  },
}))
```

## Available Commands

### AI Tracking Sidecar

Epic 4 introduces a Python sidecar foundation for AI tracking. Commands live in
`src-tauri/src/commands/ai_tracking.rs` and communicate with the singleton
`SidecarManager` in `src-tauri/src/sidecar/`.

| Command               | Purpose                                         |
| --------------------- | ----------------------------------------------- |
| `startAiTracking`     | Validate video path, enqueue job, start sidecar |
| `cancelAiTracking`    | Cancel queued/running sidecar job               |
| `listAiTrackingQueue` | Inspect active + pending FIFO jobs              |

### AI tracking pipeline events (Sprint 3)

Once `startAiTracking` returns successfully, the Rust consumer task forwards
sidecar messages as Tauri events the frontend can `listen()` to:

| Event                  | Payload (camelCase JSON)               |
| ---------------------- | -------------------------------------- |
| `tracking-frame-batch` | `{ frames: TrackedFrame[] }`           |
| `ai-tracking-progress` | `{ jobId, currentFrame, totalFrames }` |
| `ai-tracking-complete` | `{ jobId, totalFrames }`               |
| `ai-tracking-error`    | `{ jobId, message, recoverable }`      |

`tracking-frame-batch` is the hot path, and it carries a whole batch: the
pipeline produces and persists frames in batches of `CHECKPOINT_BATCH_SIZE`,
and one event per frame meant ~135,000 serialized IPC messages for a
90-minute match at 25 fps, each waking every open window to run the same
scope check and discard the payload. `useDetectionFrames` merges every frame
of the batch into a ref-managed sorted array — refreshing its buffer once per
batch, not once per frame — and answers `getFrameAt(timeSec)` via binary
search; it accepts an optional `sourceVideoSize` so wire pixel bboxes can be
normalized to `[0,1]` to match the existing `DetectionFrame` contract.

The event name lives in `TRACKING_FRAME_BATCH_EVENT` (`commands/ai_tracking.rs`)
and nothing but the string connects it to the hook, so a Rust-side test asserts
`useDetectionFrames.ts` still listens for it.

### AI tracking smoothing (Sprint 4)

End-of-job the sidecar runs interpolation + Savitzky-Golay smoothing and
emits a `SmoothedTrackBatch` (window=11, polyorder=3, bidirectional). The
Rust consumer UPDATEs `tracking_frames` rows from `source='ai-raw'` to
`source='ai'` with the smoothed bbox values — physically required because
acausal smoothing can't run streaming (F36).

If the smoother crashes (OOM etc), `ai-raw` rows stay queryable. The
`getAiTrackingResumeInfo(projectId, videoId)` command surfaces the
checkpoint + row counts so the frontend can offer Re-smooth.

Detection rows also land in DuckDB's `tracking_frames` table with
`source = 'ai_tracking'` and a synthesized `player_id = ai-track-{trackId}`
to coexist with CSV-imported Path A data.

### Auto-calibration (Sprint 5.5a) — invisible

`autoCalibrateField(videoPath, timeMs?)` decodes one frame and runs the
calibration ladder inside the sidecar:

1. **OpenCV classical**: HSV green-mask → largest contour → `approxPolyDP` to
   4 vertices → confidence = polygon-area / convex-hull-area. ~75% success
   on F#1 (fixed high-camera) footage; MIT-clean, no model file.
2. **TVCalib ONNX** (Sprint 5.5b slot, ships when user trains the model).
3. Failure → `pointsPixel: null` → caller falls back to manual
   `CalibrationDialog`.

`TelestrationPanel` fires this automatically on clip selection — the user
never sees a "Start AI tracking" button. Sequence:
clip select → loadCalibration (cached) → autoCalibrateField (if absent) →
saveCalibration → startAiTracking. Manual dialog only on auto failure.

### Field calibration (Sprint 2)

Calibration commands live in `src-tauri/src/commands/field_calibration.rs`
and back the 4-point Konva picker in `src/features/tracking-ai`.

| Command                       | Purpose                                                                     |
| ----------------------------- | --------------------------------------------------------------------------- |
| `validateCalibrationGeometry` | Pure check: convexity, aspect 1.2–2.5, inner angle ≥30°                     |
| `saveCalibration`             | Solve DLT homography, upsert `video_calibrations` row                       |
| `loadCalibration`             | Load by `(projectId, videoId, segmentIdx)`                                  |
| `verifyCalibrationWithFrame`  | Project bbox bottom-centers through `homography` and count inside the field |

Storage lives in SQLite table `video_calibrations` (migration v14). The
homography is solved with an 8×8 LU decomposition via `nalgebra`; the inverse
is stored alongside. `homography` is pixel→field (m); the inverse is
field→pixel.

AI inference (detection, tracking, calibration, scene cuts) runs **in-process**
in the `inference` module — there is no Python sidecar. Job runners publish
`SidecarMessage` events onto an in-process broadcast (`sidecar::SidecarManager`,
a historical name) that the command layer consumes. ONNX weights are bundled
under `src-tauri/resources/models/` and resolved by `commands::model_paths`
(override with the `DATABALLPRO_AI_DETECTOR_MODEL` / `DATABALLPRO_AI_PITCH_MODEL`
env vars for QA).

| Command                  | Parameters                            | Returns                          | Description         |
| ------------------------ | ------------------------------------- | -------------------------------- | ------------------- |
| `greet`                  | `name: string`                        | `string`                         | Simple greeting     |
| `loadPreferences`        | none                                  | `Result<AppPreferences, string>` | Load preferences    |
| `savePreferences`        | `preferences: AppPreferences`         | `Result<null, string>`           | Save preferences    |
| `sendNativeNotification` | `title: string, body: string \| null` | `Result<null, string>`           | System notification |

## Dependencies

```toml
# src-tauri/Cargo.toml
specta = { version = "=2.0.0-rc.22", features = ["derive", "serde_json"] }
tauri-specta = { version = "=2.0.0-rc.21", features = ["typescript"] }
specta-typescript = "=0.0.9"
```

Note: Using exact versions (`=`) during RC phase to prevent breaking changes.

## References

- [tauri-specta GitHub](https://github.com/specta-rs/tauri-specta)
- [Specta documentation](https://specta.dev/docs/tauri-specta/v2)
