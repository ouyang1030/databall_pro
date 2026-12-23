# Tauri Commands

The frontend calls Rust only through `src/lib/bindings.ts`, which
[tauri-specta](https://github.com/specta-rs/tauri-specta) generates from the
commands. Never call `invoke()` yourself: an `ast-grep` rule refuses it.

## Call a command

```typescript
import { commands } from '@/lib/tauri-bindings'

const result = await commands.updateProjectMetadata(
  projectDir,
  author,
  description,
  keywords
)
if (result.status === 'error') {
  toast.error(
    t('projectSettings.saveFailed', { message: result.error.message })
  )
  return
}
toast.success(t('projectSettings.saved'))
```

A command that can fail returns `{ status: 'ok', data }` or `{ status: 'error',
error }`; one that cannot returns its value. There is no helper that unwraps the
result. See [error-handling.md](./error-handling.md).

Change preferences with `useUpdatePreferences()` from `src/services/preferences.ts`,
which merges the change into the current ones.

## Add a command

1. Write it in `src-tauri/src/commands/<area>.rs`, and declare a new file in
   `commands/mod.rs`:

   ```rust
   #[tauri::command]
   #[specta::specta]
   pub async fn load_tracked_players(
       app: AppHandle,
       project_id: String,
   ) -> AppResult<Vec<TrackedPlayer>> {
       blocking::with(app, move |db: &DuckDb| db.tracked_players(&project_id)).await
   }
   ```

   Types that reach the frontend derive `Serialize`, `Deserialize` and
   `specta::Type`.

2. Register it in `src-tauri/src/bindings.rs`, as `<area>::<command>`.
3. Add it to `commands.allow` in
   `src-tauri/permissions/first-party-commands.toml`. Without this, the call
   compiles and Tauri refuses it at runtime. A test compares the two lists. Remote
   pages have their own list, `web-player.toml`.
4. Run `npm run rust:bindings` and commit `src/lib/bindings.ts` with the Rust code.
   Never edit that file by hand.
5. If tested components call it, mock it in `src/test/setup.ts`. See
   [testing.md](./testing.md).

`src-tauri/src/bindings.rs` lists every command there is.

## Where a command runs

Tauri runs a command without `async` on the main thread, where it blocks the
interface, and an `async` one on a tokio worker, which a blocking body keeps busy
until it ends. A few slow queries at once then hold up every other command and
event, without any error.

So a command that can take longer than a few milliseconds is an `async fn` that
hands its work to `commands::blocking`: `blocking::with` for one database,
`blocking::run` for the app handle. That covers

- everything that touches a database,
- FFmpeg and other child processes,
- model inference and frame decoding.

Take `AppHandle`, not `State<'_, DuckDb>` or `State<'_, SqliteDb>`. A `State`
borrows the call and cannot move to the blocking thread;
`.ast-grep/rules/rust/no-db-state-in-async-command.yml` refuses it. `AppHandle` and
`Window` can both move, so progress events work from there.

## Events from Rust

Long jobs report through events. Fields are camelCase; one with another spelling is
lost without an error.

| Event                        | Payload                                                         | Sent by                                            |
| ---------------------------- | --------------------------------------------------------------- | -------------------------------------------------- |
| `provider-import-progress`   | `{ datasetId, stage, completed, total, message }`               | `provider_import.rs`                               |
| `tracking-frame-batch`       | `{ jobId, projectId, videoId, frames }`                         | `ai_tracking.rs`                                   |
| `ai-tracking-progress`       | `{ jobId, projectId, videoId, currentFrame, totalFrames }`      | `ai_tracking.rs`                                   |
| `ai-tracking-complete`       | `{ jobId, projectId, videoId, totalFrames }`                    | `ai_tracking.rs`                                   |
| `ai-tracking-error`          | `{ jobId, projectId, videoId, message, recoverable }`           | `ai_tracking.rs`                                   |
| `ai-tracking-backend`        | `{ provider, fps }`                                             | `ai_tracking.rs`                                   |
| `field-tracking-progress`    | `{ jobId, currentFrame, totalFrames, written }`                 | `field_calibration.rs`                             |
| `field-tracking-complete`    | `{ jobId, totalFrames, written, meanConfidence, lowConfCount }` | `field_calibration.rs`                             |
| `field-tracking-error`       | `{ jobId, message }`                                            | `field_calibration.rs`                             |
| `proxy-progress`             | `{ videoPath, progress }`                                       | `proxy.rs`                                         |
| `video-export-progress`      | `{ jobId, done, total }`                                        | `video_export.rs`                                  |
| `burn-in-export-progress`    | `{ exportId, phase, progress }`                                 | `burn_in.rs`                                       |
| `live-capture-interrupted`   | The error text. The frontend reconnects                         | `live.rs`                                          |
| `live-capture-ended`         | None. The source ended by itself                                | `live.rs`                                          |
| `web-player-stream-detected` | `{ url, headers }`                                              | `web_player.rs`                                    |
| `cross:annotation-changed`   | `{ projectDir, projectId }`                                     | See [cross-window-sync.md](./cross-window-sync.md) |

Only the string connects sender and listener. For `tracking-frame-batch` and
`web-player-stream-detected`, a Rust test checks that the frontend still uses the
same name.

## AI tracking

`startAiTracking`, `cancelAiTracking` and `listAiTrackingQueue` live in
`commands/ai_tracking.rs`. One job runs at a time; another start is refused.

- Frames arrive in batches, the first of 16 and the rest of 60, so that the first
  boxes appear early and long clips do not flood the windows with events. The first
  batch replaces the clip's earlier tracking.
- Rows are written as `ai-raw`, with the player id `{videoId}::ai-track-{trackId}`.
  At the end of the job, gaps are filled and tracks smoothed, and the rows become
  `ai`. If smoothing fails, the raw rows stay readable.
- The ONNX models are in `src-tauri/resources/models/`. For a test,
  `DATABALLPRO_AI_DETECTOR_MODEL` and `DATABALLPRO_AI_PITCH_MODEL` point to others.

## Field calibration

Selecting a clip only loads a saved calibration. The analyst runs **Auto map**
(`startFieldTracking`) or places points. Player detection then starts by itself once
the overall confidence reaches 90 %. Below that, the panel offers a button to start it
anyway.

| Command                              | Purpose                                                                                       |
| ------------------------------------ | --------------------------------------------------------------------------------------------- |
| `startFieldTracking`                 | Auto map: calibrates the whole clip and saves the result as `auto_track` rows                 |
| `saveCalibrationFromCorrespondences` | Saves a keyframe from four or more points. Every manual save goes through it                  |
| `loadCalibration`                    | The keyframe at one time                                                                      |
| `calibrationAtTime`                  | The pose at any time: the automatic track with manual corrections, else between two keyframes |
| `calibrationTrackSeries`             | The same for the whole clip, so the overlay needs no call per frame                           |
| `listCalibrationKeyframes`           | The keyframes, without the automatic rows                                                     |
| `listCalibrationReviewSpans`         | Stretches to check: gaps and low confidence                                                   |
| `deleteCalibrationKeyframe`          | Removes a keyframe and leaves the automatic track in place                                    |
| `verifyCalibrationWithFrame`         | Counts how many detected players stand inside the pitch                                       |

For each frame, Auto map tries `inference::field_calib::calibrate_with_policy`: pitch
keypoints refined against the lines, then the green area, then weaker keypoints, then
the centre circle.

Everything is stored in the SQLite table `video_calibrations`, by project, video and
time. `homography` turns pixels into metres on the pitch, and its inverse is stored
beside it.

### What a save has to pass

`saveCalibrationFromCorrespondences` refuses three kinds of broken calibration:

1. **All points on one line.** They cannot fix a pose. This is checked on the input,
   because the collapsed result still fits every point.
2. **A pose that misses its own points.** The median distance must stay under
   `MAX_REFERENCE_RESIDUAL_M` (10 m). Good poses measure 0 m; points in the wrong order
   measured 34 m.
3. **A folded outline.** The corners of the pitch must form a simple quadrilateral.

It does not check **where** the corners land. A broadcast camera that moves puts them
thousands of pixels outside the frame, and bounds on the shape of the outline refused
such good poses.

### Which times the automatic track covers

`track_corners_at` decides this for every reader. It averages the samples within
120 ms, else interpolates between two samples at most `MAX_TRACK_GAP_MS` (250 ms)
apart, else takes the nearest within that distance. Otherwise it returns `None` and
the keyframes answer. A cancelled Auto map therefore says nothing about the part of
the clip it did not reach.

## Versions

`specta`, `tauri-specta` and `specta-typescript` are pinned with `=` in
`src-tauri/Cargo.toml`, because their release candidates break each other.
