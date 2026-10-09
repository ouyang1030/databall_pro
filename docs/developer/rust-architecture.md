# Rust Architecture

> _Last reviewed: 2026-09-21. Refresh this header whenever you re-audit
> the module tree below against `src-tauri/src/`._

Module organization and patterns for the Tauri backend.

## Module Structure

```
src-tauri/src/
├── main.rs              # Entry point (just calls lib::run())
├── lib.rs               # App setup, plugins, startup logic
├── bindings.rs          # tauri-specta command registration
├── types.rs             # Shared types, constants, validation
├── error/               # AppError + AppResult
├── http.rs              # Shared local-HTTP serving (both local servers)
├── parsers/             # CSV / JSON tracking-data importers
├── models/              # Domain types (TrackingFrame, GapInterval, ...)
├── sidecar/             # AI sidecar process manager + IPC protocol
│   ├── mod.rs
│   ├── ipc.rs
│   ├── protocol.rs
│   └── queue.rs
├── commands/            # Command handlers by domain
│   ├── mod.rs
│   ├── ai_tracking.rs
│   ├── annotation.rs
│   ├── blocking.rs      # async-runtime → blocking-pool handoff
│   ├── burn_in.rs
│   ├── code_window.rs
│   ├── export.rs
│   ├── field_calibration.rs / # geometry/ submodule
│   ├── gaps.rs
│   ├── live.rs / # pid/hls_server/devices/ffmpeg submodules
│   ├── notifications.rs
│   ├── preferences.rs
│   ├── project.rs
│   ├── scope.rs         # runtime asset/fs scope grants
│   ├── tracking.rs
│   ├── vfx.rs
│   └── video.rs
├── db/                  # DuckDB (analytics) + SQLite (metadata)
│   ├── duckdb.rs        # core + connect / schema / inserts
│   ├── frames.rs        # extension impl — single-frame + bulk reads
│   ├── gaps.rs          # extension impl — gap persistence
│   ├── metrics.rs       # extension impl — physical-metric queries
│   ├── tracking.rs      # extension impl — AI tracking persistence
│   └── sqlite.rs
└── utils/               # Shared helpers; platform `#[cfg]` stays inside them
    ├── disk.rs          # free-space check (statvfs / GetDiskFreeSpaceExW)
    ├── fs.rs            # atomic write / copy / replace
    ├── path.rs          # validate_path, validate_parent_path, resolve_within
    ├── process.rs       # hide_console, tie_to_host, tie_child_to_host
    └── redact.rs        # credential redaction for logs
```

### The two local HTTP servers

The app runs two loopback servers: `commands::video`'s media server, which
streams project videos to the webview, and `commands::live::hls_server`, which
serves the live-capture preview. They were written separately and drifted —
same request parsing, same token check, same Range logic, but only one of them
confined the served path correctly, and the other's guard
(`dir.join(p).starts_with(dir)`) was lexical and therefore no guard at all.

Everything shared now lives in `src/http.rs`: request parsing (which reads
until the head is complete rather than trusting one `read()`), the token
check, CORS, content-type lookup, Range replies and the accept loop. Each
server keeps only its own routing and path policy — `validate_path` for the
media server's absolute, user-chosen files, `resolve_within` for the HLS
server's confinement to a serving directory. **A third local server should
extend `http.rs`, not copy either handler.**

Large command files (`live.rs`, `field_calibration.rs`) have been split
into sibling submodules under directories of the same name — see Rust
2021's `foo.rs` + `foo/bar.rs` co-existence rule. The `db/` directory
routes sibling `impl DuckDb` blocks through `with_conn` / `with_conn_mut`.
The connection fields are visible only to the parent `db` module so its
project-session publisher can replace the SQLite and DuckDB pair atomically.

### Project database sessions

Project open and creation prepare candidate SQLite and DuckDB connections,
run every schema migration, and read project metadata before publishing either
connection. `db::commit_project_session` then holds both connection locks and
replaces the pair together. A failed candidate or a stale concurrent open
therefore leaves the active session usable.

Long-running provider imports, AI tracking jobs, and per-frame field calibration
jobs acquire a `DuckDbWriteLease` for the exact `project-tracking.duckdb` path
they started against. A project switch is rejected while such a lease exists,
and queued AI jobs carry the expected database path so they cannot resume against a later
project connection. Field calibration also verifies the matching SQLite path,
reserves one active job per project/video, and holds the reservation until its
persistence consumer finishes. Re-entering that video's Auto map returns the
active job ID so its progress and cancellation controls can reconnect. The
first field-track batch deletes the old automatic track and inserts the
replacement inside one SQLite transaction; failed preparation or insertion
leaves the prior track intact. Connection failures preserve the current
connection and all DuckDB recovery files;
application code must never delete a WAL to recover from an open error.

Native inference jobs use one bounded `tokio::sync::mpsc` channel per job. The
runner calls `blocking_send`, and a blocking-pool consumer performs ordered
database writes, so a slow database applies backpressure without dropping frame
batches or terminal messages. Persistence errors cancel the runner, drain it to
its terminal acknowledgement, release the queue slot, and emit exactly one job
error. Never route correctness-critical job messages through a shared broadcast
channel: lagged broadcast receivers are allowed to lose messages.

## Adding New Commands

### 1. Create or update a command module

```rust
// src-tauri/src/commands/my_feature.rs
use tauri::AppHandle;

/// Brief description of what this command does.
#[tauri::command]
#[specta::specta]
pub fn my_command(app: AppHandle, input: String) -> Result<String, String> {
    // Implementation
    Ok(format!("Processed: {input}"))
}
```

### 2. Export from commands/mod.rs

```rust
pub mod my_feature;
```

### 3. Register in bindings.rs

```rust
pub fn generate_bindings() -> Builder<tauri::Wry> {
    use crate::commands::{my_feature, /* ... */};

    Builder::<tauri::Wry>::new().commands(collect_commands![
        my_feature::my_command,
        // ... other commands
    ])
}
```

### 4. Regenerate TypeScript bindings

```bash
npm run rust:bindings
```

## Type Patterns

### Shared Types (types.rs)

Types shared between commands go in `types.rs`:

```rust
use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct MyData {
    pub field: String,
}
```

**Note:** `#[derive(Type)]` from specta is required for TypeScript generation.

### Error Types

Use typed enums for errors the frontend needs to handle:

```rust
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "type")]
pub enum MyError {
    NotFound,
    ValidationError { message: String },
    IoError { message: String },
}
```

The `#[serde(tag = "type")]` makes errors easy to match in TypeScript:

```typescript
if (error.type === 'ValidationError') {
  console.log(error.message)
}
```

### Validation Functions

Keep validation in `types.rs` for reuse:

```rust
pub fn validate_input(input: &str) -> Result<(), String> {
    if input.is_empty() {
        return Err("Input cannot be empty".to_string());
    }
    Ok(())
}
```

## Platform-Specific Code

Use conditional compilation for platform-specific behavior:

```rust
#[cfg(target_os = "macos")]
fn macos_specific() { /* ... */ }

#[cfg(desktop)]
fn desktop_only() { /* ... */ }

#[cfg(not(target_os = "linux"))]
fn non_linux() { /* ... */ }
```

There is no `utils/platform.rs`. A platform difference belongs inside the
shared helper that hides it (`utils/process.rs`, `utils/disk.rs`), so call
sites stay unconditional. See [cross-platform.md](./cross-platform.md).

## Per-Frame Inference Pipelines

### Parallel preparation, sequential state

Per-frame video work usually splits into a half that depends only on the frame
(masks, model inference) and a stateful half that must see frames in order
(temporal repair, smoothing). Auto map (`inference/field_calib/track.rs`)
runs the first half on a worker pool and the second on the job thread via
`run_frame_ordered`:

```text
job thread:  decode ──(index, frame)──► bounded channel
workers ×N:  prepare(frame) ──(index, result)──►
job thread:  reorder by index ──► stateful step ──► emit
```

- The consumer sees results strictly in input order, so its output is
  identical to a sequential loop whatever the completion order.
- At most `2 × workers` frames are alive at once; drop the decoded image in
  `prepare` and keep only what the stateful step needs.
- Cancellation stops feeding and drains what is in flight; an error at frame
  `k` is returned after frames `0..k` are consumed.
- Worker count is `available_parallelism() − 1`, clamped to `1..=8`. Models
  behind a session mutex serialize inference on their own; other workers keep
  doing CPU work meanwhile.

### Measure the pipeline that ships, not the one that was profiled

Per-frame cost claims go stale silently, because the model can be replaced
without the profile being retaken. The AI-tracking forward-pass figure quoted
for months (458 ms/frame) was measured on `RFDETRBase @ 1288²`; the app has
shipped `RFDETRMedium @ 1024²` since. Auto map is the cautionary case in the
other direction — it was assumed to be model-bound and turned out to be 81%
classical morphology, 10% model.

So `inference/stage_probe.rs` is instrumentation on the real path rather than a
benchmark harness: the tracking pipeline and the detector report into one
`StageProbe`, and the job logs ms/frame and share per stage at the end.

```bash
DBP_TRACK_PROBE=1 DBP_TEST_CLIP=/path/clip.mp4 DBP_FRAME_SKIP=2 \
  cargo test --release --test native_tracking -- --ignored --nocapture
```

- Disabled, `StageProbe::time` does not read the clock at all — a bool test per
  stage per frame.
- Shares are taken against the frame's **wall time**, and the residual is
  printed as `unaccounted`. A large residual means the stage list is wrong,
  which is exactly what a profile is for; rescaling shares to sum to 100 would
  hide it.
- `StageReport` is plain numbers, so the arithmetic and the formatting are unit
  tested without running a job.
- The same opt-in report also names model/session load, stream open, the frame
  loop, offline merge/smoothing, raw and smoothed database writes, first-batch
  latency and total time to the UI completion event. The frame-loop stage table
  does not include those asynchronous consumer and post-pass costs.
- Tracking emits the first 16 processed frames immediately, then uses 60-frame
  steady-state batches. This shortens time to the first visible boxes while
  keeping database and cross-window event traffic bounded. Every batch is still
  followed by its checkpoint, and job end/cancellation flushes the partial tail.

### Rate-dependent limits are durations, not frame counts

Anything justified by physics — how far a straight line diverges from real
motion, how long a player can be occluded and still be the same player — is a
claim about elapsed time. Held as a frame count it silently retunes itself
whenever the pipeline's frame stride changes, and in the direction that
surprises: sampling _more_ densely repairs _less_.

This codebase has made the mistake twice and fixed it twice, and both fixes are
pinned by a test whose name is the lesson:

- `byte_track::LOST_TRACK_BUFFER_S` →
  `the_lost_buffer_is_a_duration_not_a_frame_count`
- `smoother::MAX_INTERPOLATION_GAP_S` →
  `the_bridging_window_is_a_duration_not_a_frame_count`

Both convert with the **processed** rate (source fps ÷ stride), which is what
`pipeline.rs` passes to the tracker and the smoother. `max_consecutive_abstain`
is derived from the bridging window rather than tuned, so an abstention can
never leave a gap the smoother then refuses to bridge — asserted at every rate
the pipeline can produce.

### Speed-ups must not move a byte

Calibration quality rests on the classical mask pipeline
(`inference/field_calib/mask.rs`, `chamfer.rs`). When optimizing it, keep the
previous implementation in a `#[cfg(test)] mod reference` and assert
byte-for-byte equality (`dt` compared bitwise) across sizes, kernels and
content — plus the opt-in real-clip tests:

```bash
cd src-tauri
DBP_PROBE_CLIP=/path/clip.mp4 DBP_FFMPEG=/opt/homebrew/bin/ffmpeg \
  cargo test --release --lib real_clip -- --ignored --nocapture --test-threads=1
```

An intended change to mask output means changing the reference too, on
purpose.

### Calibration accuracy is measured against manual keyframes

Changes that are _meant_ to move calibration output (thresholds, fallbacks,
smoothing) are judged on ground truth: the projects' own manual keyframes,
outlier-cleaned, via the opt-in `calibration_benchmark`
(`inference/field_calib/bench.rs` — its module docs say how to annotate and
run it). It reports per-keyframe grid error in px at 1080p, by project and by
calibration method, for two stages of the same run: **smoothed** (the tracker's
output) and **saved** (that output re-smoothed the way the save path does it,
then read back through `track_corners_at` the way the overlay reads it). The
saved figure is what users see; a change that moves one stage and not the other
lives in the save path. Raw poses are in the `DBP_CALIB_BENCH_OUT` JSON as well.
Footage and annotations stay in the projects; only the harness is committed.

A behaviour change large enough to argue about ships behind a
`CalibrationPolicy` flag with a benchmark variant beside it, so the A/B is one
run rather than two builds — and the flag's default is set by that measurement,
not by the intent that motivated it. Two of them are live: the centre-circle
initialiser (`circle_initialiser`, on — coverage on broadcast midfield views)
and the line mask without players (`suppress_players`, off — measured a wash
alone and worse under the initialiser).

### A refusal belongs in the fit, not in each caller

Every acceptance in the ladder ends at the same place: `chamfer::refine`'s
inlier ratio, compared against `ACCEPT_INLIER_RATIO`. A fit that must never be
emitted is therefore refused by scoring it `0.0` there — the ladder, the rescue
rungs and the frame tracker's jump verification all inherit it, and none of them
needs a guard of its own. What the refine cannot see (a raw keypoint pose that
skipped refinement altogether) is held to the same floor explicitly, with
`chamfer::shows_pitch`.

## Plugin Registration (lib.rs)

Plugins are registered in `lib.rs` during app setup:

```rust
// Desktop-only plugins
#[cfg(desktop)]
{
    app_builder = app_builder.plugin(tauri_plugin_window_state::Builder::new().build());
}

// All platforms
app_builder = app_builder
    .plugin(tauri_plugin_fs::init())
    .plugin(tauri_plugin_dialog::init())
```

**Order matters:** Single-instance plugin must be registered first.

## Conventions

| Pattern           | Example                                                       |
| ----------------- | ------------------------------------------------------------- |
| Command naming    | `snake_case` (`load_preferences`, not `loadPreferences`)      |
| Error returns     | `Result<T, String>` for simple errors, typed enum for complex |
| Logging           | Use `log::info!`, `log::debug!`, etc.                         |
| String formatting | `format!("{variable}")` not `format!("{}", variable)`         |
| App handle        | Pass `AppHandle` not `Window` when possible                   |

## Expanding This Architecture

When adding new features:

1. **New command domain?** Create new file in `commands/`
2. **New shared types?** Add to `types.rs`
3. **Platform-specific behaviour?** Put the `#[cfg]` inside a helper in `utils/`
4. **Writing a file?** Use `utils/fs.rs` — see [data-persistence.md](./data-persistence.md)
5. **New plugin?** Register in `lib.rs` setup
