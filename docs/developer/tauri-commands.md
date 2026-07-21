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

Commands using `serde_json::Value` (like `saveEmergencyData`) have `JsonValue` typed parameters:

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
await commands.saveEmergencyData(filename, data as JsonValue)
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

| Command               | Purpose                                           |
| --------------------- | ------------------------------------------------- |
| `detectAiCapability`  | Runtime support check, including Intel macOS gate |
| `startAiTracking`     | Validate video path, enqueue job, start sidecar   |
| `cancelAiTracking`    | Cancel queued/running sidecar job                 |
| `listAiTrackingQueue` | Inspect active + pending FIFO jobs                |
| `detectSceneCuts`     | Request scene-cut scan over IPC, await result     |

### AI tracking pipeline events (Sprint 3)

Once `startAiTracking` returns successfully, the Rust consumer task forwards
sidecar messages as Tauri events the frontend can `listen()` to:

| Event                  | Payload (camelCase JSON)                        |
| ---------------------- | ----------------------------------------------- |
| `tracking-frame`       | `TrackedFrame { frameIdx, tsMs, detections[] }` |
| `ai-tracking-progress` | `{ jobId, currentFrame, totalFrames }`          |
| `ai-tracking-complete` | `{ jobId, totalFrames }`                        |
| `ai-tracking-error`    | `{ jobId, message, recoverable }`               |

`tracking-frame` is the hot path — emitted once per processed frame. The
existing `useDetectionFrames` hook buffers these in a ref-managed sorted
array and answers `getFrameAt(timeSec)` via binary search; it accepts an
optional `sourceVideoSize` so wire pixel bboxes can be normalized to `[0,1]`
to match the existing `DetectionFrame` contract.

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

| Command                   | Parameters                            | Returns                          | Description         |
| ------------------------- | ------------------------------------- | -------------------------------- | ------------------- |
| `greet`                   | `name: string`                        | `string`                         | Simple greeting     |
| `loadPreferences`         | none                                  | `Result<AppPreferences, string>` | Load preferences    |
| `savePreferences`         | `preferences: AppPreferences`         | `Result<null, string>`           | Save preferences    |
| `sendNativeNotification`  | `title: string, body: string \| null` | `Result<null, string>`           | System notification |
| `saveEmergencyData`       | `filename: string, data: JsonValue`   | `Result<null, string>`           | Save recovery data  |
| `loadEmergencyData`       | `filename: string`                    | `Result<JsonValue, string>`      | Load recovery data  |
| `cleanupOldRecoveryFiles` | none                                  | `Result<number, string>`         | Cleanup old files   |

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
