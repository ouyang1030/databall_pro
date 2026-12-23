# Rust Architecture

How the Tauri backend in `src-tauri/src/` is organised.

## Modules

| Path                 | Contents                                                                                                 |
| -------------------- | -------------------------------------------------------------------------------------------------------- |
| `main.rs`, `lib.rs`  | Entry point; plugins, managed state, startup and shutdown                                                |
| `bindings.rs`        | Registers every command for tauri-specta                                                                 |
| `commands/`          | Commands, one file per area. `mod.rs` lists them                                                         |
| `models/`            | Types that reach the frontend, by area                                                                   |
| `types.rs`           | `AppPreferences` and its validation                                                                      |
| `error/`             | `AppError` and `AppResult`                                                                               |
| `db/`                | `SqliteDb` and `DuckDb`, with the queries and migrations                                                 |
| `parsers/`           | Provider files (`provider/`), CSV, FIFA timelines                                                        |
| `sync/`              | Finds the tracking frame at which each provider event's player touched the ball                          |
| `inference/`         | AI in the app's own process: detection, tracking, field calibration                                      |
| `sidecar/`           | Job slot, cancellation and one message channel per AI job. The name dates from an earlier Python process |
| `provider_export.rs` | The provider's part of the data export                                                                   |
| `http.rs`            | What the two local HTTP servers share                                                                    |
| `utils/`             | Atomic writes, path checks, child processes, free disk space, redaction, scratch folders                 |

A large command file such as `live.rs` or `field_calibration.rs` keeps its parts in
a folder of the same name. `db/` spreads `impl DuckDb` over several files, which all
reach the connection through `with_conn` and `with_conn_mut`.

To add a command, see [tauri-commands.md](./tauri-commands.md); for errors,
[error-handling.md](./error-handling.md); for differences between systems,
[cross-platform.md](./cross-platform.md).

### The two local HTTP servers

`commands::video` streams project videos to the webview, and
`commands::live::hls_server` serves the preview of a live capture. `http.rs` holds
what they share: request parsing, token check, CORS, content types, Range replies
and the accept loop. Each server keeps only its routes and its rule for paths:
`validate_path` for the videos the user chose, `resolve_within` for the preview's
folder. **A third server extends `http.rs`. Do not copy a handler**: two copies once
drifted apart, and one of them no longer confined its paths.

## Project database sessions

Opening or creating a project prepares both connections, runs every migration and
reads the metadata before anything is published. `db::commit_project_session` then
replaces both connections together. If something fails, or another project was opened
meanwhile, the active session stays usable. Never delete a WAL file to recover from
an open error.

Provider imports, AI tracking and field calibration hold a `DuckDbWriteLease` for the
`project-tracking.duckdb` they started with. While one exists, another project cannot
be opened, and a job cannot write to the wrong project.

### AI jobs

| Job                              | At a time                 | A second start                                       |
| -------------------------------- | ------------------------- | ---------------------------------------------------- |
| AI tracking                      | One in the app            | Is refused, not queued                               |
| Field calibration (**Auto map**) | One per project and video | Returns the running job, so its progress shows again |

Each job has its own bounded `mpsc` channel. The runner uses `blocking_send`, so a
slow database slows the job down instead of losing frames. If a write fails, the job
is cancelled and sends exactly one error. Do not send job messages over a broadcast
channel: a slow receiver loses messages there.

A new calibration replaces the old automatic track batch by batch, each batch in one
transaction and only for the time it covers. After a cancelled or failed pass, the
earlier track is still there from that point on.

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

## Conventions

| Topic             | Rule                                                                  |
| ----------------- | --------------------------------------------------------------------- |
| Command names     | `snake_case`                                                          |
| Errors            | `AppResult<T>`                                                        |
| Logging           | `log::info!`, `log::debug!` and so on; see [logging.md](./logging.md) |
| Formatting        | `format!("{variable}")`, not `format!("{}", variable)`                |
| App handle        | `AppHandle` rather than `Window`, unless the window matters           |
| Writing a file    | `utils/fs.rs`; see [data-persistence.md](./data-persistence.md)       |
| Platform `#[cfg]` | Inside a helper in `utils/`, so that callers stay the same everywhere |
| Plugins           | Registered in `lib.rs`; see [tauri-plugins.md](./tauri-plugins.md)    |
