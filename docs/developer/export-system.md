# Export System

Data export (annotation list, frame-by-frame annotations, provider events,
fused tracking and annotations), one video of chosen annotations, and Pitch
Panel media.

## Overview

**Rust:** `src-tauri/src/commands/export.rs`,
`src-tauri/src/commands/export/annotation_list.rs`,
`src-tauri/src/commands/video_export.rs`
**Dialogs:** `src/features/export/components/DataExportDialog.tsx`,
`src/features/export/components/VideoExportDialog.tsx`

| Table                      | One row per                 | Annotations in it    | Offered                                     |
| -------------------------- | --------------------------- | -------------------- | ------------------------------------------- |
| Annotation List            | annotation                  | those the user chose | with annotations and a loaded video         |
| Frame-by-frame Annotations | video frame                 | all of the project's | with a loaded video                         |
| Event Data                 | raw event of the bundle/CSV | none                 | listed only when the dataset has raw events |
| Fused Data                 | tracking frame              | all of the project's | with tracking frames                        |

Pointing at a table, or reaching it with the keyboard, shows its row unit, row
count or why it cannot be exported; screen readers always get them. Both export
dialogs ask where to save after **Export…**, with the system's own dialog. The
counts of the last two come from `load_data_export_rows`, asked when the dialog
opens, so they are right for a project that was reopened. Event Data goes by
**raw** events: a dataset whose events are all unmapped still has a file to
write.

Only the Annotation List and Video Export follow the Timeline's filter. The
other three always hold everything: they feed Reliability and scripts, which
must not depend on what a panel happens to show.

Standalone provider tracking is not offered as a manual format because native
tracking is already represented by Fused Data and automatically materialized
as project-root `tracking_data.csv`.

All support **CSV** and **JSON** output formats.

### Writing the file

Every data export is written atomically: rows go to a hidden, uniquely named
sibling of the chosen file (`provider_export::write_atomically`), which
replaces the destination only after serialization succeeded and was flushed.
A failure part-way — disk full, a removed drive — leaves any previous export at
that path intact and removes the temporary. JSON is streamed row by row in
every export rather than built as one in-memory document.

Fused Data reads tracking in frame-id windows of 5,000 frames
(`imported_tracking_frame_windows` + `get_imported_tracking_frames_between`,
the same assembler as the whole-match read). A first pass collects the header
columns and every row's timestamp — the annotation mapping needs the whole
timeline — and the second writes rows window by window, carrying the ball-motion
finite differences across boundaries (`BallMotionTracker`). On a full match
(168,829 frames, 3.2M player samples) peak memory went from 1.2–1.4 GB to
~150 MB with byte-identical output; the extra pass adds roughly one second.

The output path is checked with `validate_parent_path` before anything is
written. The SQLite singleton is held only while the project row and
annotations are read (`with_conn_at`, so the path must name the open project);
the DuckDB read and the file write run after it is released, so annotation
edits are not queued behind a long export.

## Choosing Annotations

Shared by the Annotation List and Video Export: `useExportSelection` (what is
chosen), `useExportGroups` (by source) and `ExportAnnotations` (the list).

- **Scopes.** All annotations; the Timeline's filter, read through
  `useTimelineFilter(projectId).passing` so the count is the Timeline's; and the
  playing list, offered only while a matrix number plays. The dialog starts on
  the filter when there is one. The playing list is taken once, when the dialog
  opens, because it ends as soon as the playhead moves away.
- **Order.** By start frame, end frame and id (`playlistOrder`). A playing list
  keeps its own order; its annotations deleted since are counted.
- **Left out.** The annotation being recorded (`pendingAnnotationId`), and what
  the user unticks. Ticks are kept per annotation id, so changing the filter
  does not lose them.
- A time filter goes by the annotation's **start**, and an annotation is
  exported whole: nothing is cut to the time span.
- The state lives in a component mounted per opening and project, so no choice
  survives either.

`spanOf` (TypeScript) and `span_of` (Rust) hold the same rule: an end after the
start makes an interval; an end at or before it a moment; without an end, FIFA's
annotation is a moment and the user's is one that was never ended.

## Video Export

`export_video_ranges(job_id, video_path, output_path, ranges)` cuts the ranges,
in seconds of the video, in the order given and joins them. Rust does not know
about annotations; `videoClips.ts` turns them into ranges:

- an interval is its frames' presentation times, as the Details panel cuts a
  single clip;
- a moment is the time around it, 3 s on each side at first (`POINT_SPAN_SEC`,
  the matrix playback's own). Annotations never ended are a group of their own,
  unticked, and are cut as moments;
- all within the video. What starts after its end is left out and counted;
- overlaps are kept, one clip per annotation, or merged (`mergeOverlaps`):
  ranges that overlap or touch become one, in the order of the video.

The preview plays the same ranges the export is given, from the project's video.

The command cuts into a folder of its own under the system's temporary folder,
removed however the export ends; one that a crash left is removed at startup
once it is a day old (`utils/scratch.rs`, shared with live capture). The
project's `clips/` and the annotations' `clipPath` are not touched:
Telestration lists what is in `clips/`. Only the Details panel writes there
(`auto_clip_annotation`).

- **One encoder.** Joining copies the streams, so all cuts must come from one
  encoder. When a range only cuts with a later one of the ladder, the ranges
  before it are cut again with that one (`cut_all`).
- **A range that fails** means no file. The others are still tried, and the
  command returns the positions of all that failed; the dialog names them and
  can leave them out.
- **Progress** is the event `video-export-progress` (`jobId`, `done`, `total`);
  `done == total` means the cuts are being joined.
- **Stop** (`stop_video_export`) takes effect after the range being cut and
  returns `Cancelled`. The dialog cannot be closed during an export; opening
  another project stops it.
- What was at the chosen path stays until the new file is complete. The
  project's own video is refused as the destination.

## Pitch Panel Media

- **Frontend orchestration:** `src/features/pitch/components/PitchPanel.tsx`
- **Frame writer:** `src/features/pitch/utils/animationExport.ts`
- **Rust encoder:** `src-tauri/src/commands/pitch_export.rs`

The Pitch Panel context menu supports:

- copying the current pitch as a PNG rendered at a fixed 4238×2850 (the
  300-DPI version of a 1356×912 CSS-px pitch), carrying one 300-DPI `pHYs`
  metadata chunk. The Konva pixel ratio is derived from the live stage width
  (`getStageExportPixelRatio`, `exportRaster.ts`), so it changes with the panel
  — the _output size_ is what stays constant, not the scale factor;
- exporting a tactical animation as H.264 MP4 at 15, 20, or 30 FPS.

Animation export is MP4-only. The previous GIF and animated-clipboard paths
were removed because browser-side GIF encoding accumulated full RGBA frame
buffers and blocked the WebView main thread.

For MP4 export, playback is paused temporarily and each 1356×912 frame is
rendered, PNG-encoded, and written to an isolated app-data temporary directory
before the next frame begins. This bounds frontend memory to the active canvas
and one encoded frame. The frontend yields regularly so progress and window
events remain responsive. A typed Tauri command then runs FFmpeg off the async
runtime thread to produce an exact-frame-count H.264/yuv420p MP4. Temporary
frames are removed after success or failure, live pitch caches are reset, and
playback resumes when it was active before export.

## Provider Data Conversion

What differs between the files of the three native formats is tabulated in
[provider-bundles.md](./provider-bundles.md#exported-files).

**Rust projection/serializers:** `src-tauri/src/provider_export.rs`

Provider parsing, conversion, and serialization are separate stages:

```
raw provider bundle
  → normalized provider_* DuckDB tables
  → versioned tracking/event projection
  → CSV or JSON serializer
```

The projection is shared by automatic root CSV materialization and manual
exports. It never reads video AI rows.

### Tracking projection

- one row per provider frame;
- deterministic wide player columns (`home_<jersey>_x/y`,
  `away_<jersey>_x/y`);
- provider/period clocks, `datetime`, ball state;
- streaming ball velocity and acceleration, left empty where the ball would
  have moved faster than `BALL_SPEED_MAX_MS` (50 m/s, the QC limit): a ball
  re-placed at a restart is not a kick;
- synchronized DataBallPy-compatible and DataBallPro event columns;
- the canonical frame id and the two millisecond clocks (`timestamp_ms`,
  `period_time_ms`).

### Event projection

- one row per raw provider event, including unmapped events;
- `databallpy_event` contains only the five pinned compatible types;
- `databallpro_event` contains the extended vocabulary of twenty types (see
  [provider-bundles.md](./provider-bundles.md#events));
- nullable canonical actors, outcome, coordinates and synchronization;
- `event_id` is the row's identity: the raw event's ordinal, and the number a
  linked row is listed by in `databallpro_event_ids` of the tracking and Fused
  Data files;
- `opponent_id`, `receiver_id` and, as the final column, `facets_json` exist
  only in a Match XML + TGV or FIFA dataset's file — the adapters that fill
  them — so an F24/TRACAB file does not carry three empty columns;
- `minutes`/`seconds` are the match clock (`period_start_minutes`: the second
  half starts at 45:00, extra time at 90:00 and 105:00), as F24 and DataBallPy
  count them, not the period-relative time the tables store;
- there is no `datetime`: an event's time is its frame's, one join away
  (`tracking_frame` = `canonical_frame_id`).

`datetime` in the tracking projection is RFC 3339 with its offset for a source
whose clock is UTC (F24/F7 + TRACAB, FIFA EFI). Match XML + TGV stamps frames with the
local kick-off time and restarts the second half on the nominal hour, with no
time zone anywhere in the bundle, so its `datetime` is written without an
offset and the manifest says `"datetime_reference": "provider_local_clock"`.
The CSV import reads both forms.

Provider/debug lineage fields `dataset_id`, `export_schema_version`,
`sync_method`, `raw_payload_json`, `provenance_json`, `semantic_profile`,
`normalization_version` and `source_event_id` remain internal and are not
repeated in either projection's rows; the dataset id and schema version are in
the export manifest. `gametime_td`, `original_event_id` and
`canonical_event_id` were dropped before release; the last was
`event-<event_id>` on every mapped row and empty on the rest, and is gone from
the database too — `provider_events` is keyed by `event_id`. The
format is still named `databallpro-export-1`: while the application is in
closed testing a column change does not rename it.

The manifest's `synchronization_methods` says what chose the `tracking_frame`
values: one `{ "method", "event_count" }` entry per `sync_method` stored on the
dataset's linked events, counted from those rows when the export is written
and ordered by name. A dataset linked by two steps lists both, a dataset
imported under an earlier method reports that earlier name, and the list is
empty when no event was linked.

### CSV/JSON conversion contract

| Logical value     | CSV                  | JSON        |
| ----------------- | -------------------- | ----------- |
| null/unknown      | empty field          | `null`      |
| number            | decimal text         | JSON number |
| identifier        | text                 | JSON string |
| facets/provenance | valid JSON cell text | JSON object |

Provider JSON is streamed as an array rather than accumulated in memory. CSV
and JSON are first written to a sibling temporary file and only replace the
chosen output after serialization succeeds.

Both sanitized native adapters have field-level export Golden files under
`src-tauri/tests/fixtures/provider/*/export_golden.json`. Regression tests
compare their tracking/event CSV fields to those baselines, then compare every
CSV cell against a JSON export from the same projection. The licensed
Ajax–PSV acceptance remains aggregate/count/confidence based; no TGV output is
labelled as DataBallPy row-level parity.

The tracking serializer advances three ordered cursors—frames, player samples,
and synchronized events—and retains only the roster-sized wide-row buffer plus
events attached to the current frame. Its regression test records the peak
event buffer and verifies it is bounded by current-frame cardinality rather
than total match events.

### Automatic CSV publication

Native raw-bundle imports create verified dataset-scoped exports under
`provider-data/<dataset_id>/exports/`, then publish `tracking_data.csv`,
`event_data.csv`, and `provider_export_manifest.json` in the project root.
Hard links avoid duplicate storage on the common same-filesystem path; copying
is the cross-platform fallback. If root publication fails, the active provider
dataset and verified dataset-scoped exports remain usable and the import result
contains a warning.

## Fused Data Export

### Column Structure

Columns appear in this order:

| Column                                    | Source                                          | Description                                                          |
| ----------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------- |
| `Frame`                                   | `frame.frame_id`                                | Tracking frame ID                                                    |
| `Timestamp_Absolute`                      | `absolute_timestamp_ms`, else `frame.timestamp` | UTC wall clock, or the relative time when the source has none        |
| `Timestamp`                               | `frame.timestamp`                               | Relative timestamp (epoch-subtracted)                                |
| `Ball_X`, `Ball_Y`, `Ball_Z`              | `frame.ball`                                    | Ball coordinates; an unknown height is empty/`null`, never `0`       |
| `ball_vx`, `ball_vy`, `ball_velocity`     | ball finite differences                         | Velocity components and magnitude; empty above 50 m/s                |
| `ball_ax`, `ball_ay`, `ball_acceleration` | ball finite differences                         | Acceleration components and magnitude; empty beside an empty speed   |
| `{side}_{jersey}_X`, `{side}_{jersey}_Y`  | `frame.players[]`                               | Coordinates, named by `provider_export::player_column_layout`        |
| `{Attribute}`                             | `frame.attributes`                              | Tracking attributes, e.g. `source`, `period_id` (sorted)             |
| `databallpy_event`                        | synchronized provider events                    | Compatible event types on this frame                                 |
| `event_id`                                | synchronized provider events                    | First DataBallPy-compatible event ordinal                            |
| `sync_certainty`                          | synchronized provider events                    | Confidence for that compatible event                                 |
| `databallpro_event`                       | synchronized provider events                    | Extended event types on this frame                                   |
| `databallpro_event_ids`                   | synchronized provider events                    | `event_id` of each event on this frame, in `databallpro_event` order |
| `Annotation_Category`                     | matched annotations                             | Annotation category                                                  |
| `Annotation_Subcategory`                  | matched annotations                             | Annotation subcategory                                               |
| `Annotation_Label`                        | matched annotations                             | Annotation label                                                     |
| `Annotation_Notes`                        | matched annotations                             | Annotation notes                                                     |
| `Annotation_Team`                         | matched annotations                             | `home`, `away`, or empty for an annotation without a team            |
| `Qualifier_{group}`, `Qualifier`          | matched annotations' qualifiers                 | One column per qualifier group, then one for ungrouped qualifiers    |

The ball-motion and synchronized-event columns are present whenever the active
provider dataset has an event projection — native bundles and CSV imports
alike (`provider_events_by_frame.is_some()`). `event_id` and `sync_certainty`
refer to the first DataBallPy-compatible event named in `databallpy_event`;
extended-only events remain represented by `databallpro_event` and
`databallpro_event_ids`. Player columns share their names with
`tracking_data.csv`, so the two files join on column name.

Qualifier columns follow every other column, in both the fused and the
annotations-only export (CSV keys and JSON keys alike): `Qualifier_{group}` for
each group used in the project, in order of group name, then `Qualifier` when
any qualifier has no group. A project without qualifiers exports no such
column. Like the other annotation columns, a cell holds one part per
annotation on the frame, joined by `"; "`; an annotation's part is its
qualifiers of that group joined by `" | "`, or empty. Reliability and the
annotation compare page read columns by name, so the extra columns change
nothing for them.

`Annotation_Team` (schema v24) follows `Annotation_Notes` in both exports, so
the four columns before it keep their places. It holds the side, never a club's
name: which club is home comes from the tracking dataset's team names. Its
entries are in the order of the other annotation columns, an empty one for an
annotation without a team (`home; ` for a home annotation, then one of no
team). In Frame-by-frame Annotations, `ball_status` follows it.

### Timestamp Columns

- **`Timestamp_Absolute`**: The frame's instant in Unix seconds, taken from `provider_frame_metadata.absolute_timestamp_ms`. A source with no clock that can be read as an instant repeats the relative timestamp here: a CSV with relative seconds, and Match XML + TGV, whose stamps are the local kick-off time (`provider_export::has_utc_wall_clock`). The column stays in every Fused Data file because the Reliability tools recognise the format by it.
- **`Timestamp`**: The stored relative timestamp (original minus epoch). Smaller numbers, avoids floating-point precision issues.

`Frame` and `Timestamp` here are on the **tracking** clock. The same column
names in Frame-by-frame Annotations are on the **video** clock (see below); the
two files do not align on those columns. The Reliability tools align raters on
`Frame`, so they classify each file by its header (`Timestamp_Absolute` present
→ Fused Data, `exportClockOf` in `kappa.ts`) and refuse a set that mixes the
two, naming the odd file. The columns keep their names so existing exports and
scripts continue to work.

### Annotation Matching Logic

Each annotation is converted to the data clock once, and matched against the
tracking rows (`annotations_by_frame_index`):

```
T_data = video_time(video_frame) × driftRate + syncOffset

range annotation (end > start): every row whose own time is in
                                [T_data(start), T_data(end))
point annotation:               the single row whose span [t_k, t_k+1)
                                contains T_data(start)
```

Rounding each tracking row onto a video frame instead cannot reach every video
frame number when the video runs faster than the tracking (30 fps video over
25 Hz tracking skips one frame in six), and point annotations on unreachable
frames were silently lost. Inverting the containment places every in-extent
annotation on exactly one row at any cadence ratio.

`video_time` is the export's `VideoClock`, which interprets a frame number the
way the player recorded it. Annotation frames are positions in the player's
PTS frame index whenever it has one (`frameOfTime` in `frameNav.ts`), so the
export reads the same cache (`frame_index::cached_frame_index`, freshness
checked, never built by an export). A non-uniform index — a variable-frame-rate
phone recording measured up to 229 ms off `n / fps` — is followed exactly; a
missing index, or one within 1 ms of `n / fps` for every frame, keeps the
linear `n / fps` so constant-frame-rate exports do not change by PTS rounding.
Frames past the index extrapolate from the last PTS at the index rate.

Annotations outside the tracking extent have no row. The command returns
`FusedExportSummary { rowCount, droppedAnnotations }` and the dialog warns
with the dropped count.

Simultaneous annotations are joined with `"; "` (e.g., `"Attack; Defense"`),
ordered by start frame, end frame and id so the order is stable across exports.
The Reliability tools split on `;`, so tag text may not contain it: category,
subcategory and label are rejected with `Validation` by `create_annotation`,
`update_annotation`, `retag_annotation` and `save_code_window_layout` (tag
buttons only — text headers create no annotations), and the Code Window button
editor refuses the keystroke with an inline message. Notes are free-form.
Shared helpers: `validate_tag_text` (Rust), `containsTagSeparator`
(`src/lib/tag-separator.ts`).

### Export Parameters

| Parameter        | Source                 | Description                          |
| ---------------- | ---------------------- | ------------------------------------ |
| `project_id`     | Project metadata       | Filter annotations and tracking data |
| `sync_offset_ms` | `project.syncOffsetMs` | Sync offset in milliseconds          |
| `drift_rate`     | `project.driftRate`    | Clock drift rate                     |
| `video_fps`      | `playbackStore.fps`    | Video frame rate                     |

## Annotation List Export

`export_annotation_list(project_dir, output_path, annotation_ids, video_fps)`
writes one row per id, in the order of the ids. An id the project no longer has
is `NotFound` and nothing is written.

| Column                             | Description                                                                                  |
| ---------------------------------- | -------------------------------------------------------------------------------------------- |
| `project_id`, `annotation_id`      | Identity                                                                                     |
| `source`                           | `my_annotations`, `fifa_phase`, `fifa_event`, `fifa_player`, `fifa_legacy`                   |
| `coder_id`, `scheme_version`       | As stored; `source` is derived from them                                                     |
| `team`, `team_name`                | `home`/`away` or empty, and the active dataset's name for that side                          |
| `category`, `subcategory`, `label` | As stored                                                                                    |
| `action`                           | A FIFA player's action: its first qualifier's group, or text without one. Empty for the rest |
| `kind`                             | `interval`, `point` or `open` (the user's own without an end)                                |
| `start_frame`, `end_frame`         | As stored, also a reversed end                                                               |
| `start_s`, `end_s`, `duration_s`   | On the video's clock (`VideoClock`)                                                          |
| `notes`                            | As stored                                                                                    |
| `Qualifier_{group}`, `Qualifier`   | CSV only, as in the other exports, `" \| "`-joined                                           |
| `qualifiers_json`                  | CSV: the exact list, for text that holds a separator. JSON has it as the array `qualifiers`  |

A `point` lasts 0 s, and its `end_s` is empty without an end frame. An `open`
annotation has neither an end nor a duration, rather than a made-up one.

## Annotations-Only Export

Named "Frame-by-frame Annotations" in the dialog; the command, the file and its
default name keep the old name.

One row per **video** frame, `0 .. totalFrames - 1`, including frames with no
annotation. `totalFrames` is `playbackStore.totalFrames` — exact from the PTS
frame index when one exists.

| Column                | Description                                          |
| --------------------- | ---------------------------------------------------- |
| `Frame`               | Video frame number                                   |
| `Timestamp`           | The frame's video time (`VideoClock`), four decimals |
| `Annotation_*` (five) | `"; "`-joined, as in Fused Data                      |
| `ball_status`         | `alive`, `dead` or empty when unknown                |

A range annotation is active on `[start, end)`, a point annotation on its start
frame. An annotation whose end precedes its start is treated as a point at the
start (as Fused Data does), and a negative start clamps to frame 0.

`ball_status` is there so the Reliability tools can leave out unannotated
dead-ball frames (see `tracking-data.md`). It comes from the active tracking
dataset through the project's sync, so a wrong sync puts it on the wrong frames.
The column is omitted when the dataset never gives a status, as with TGV, or
when there is no tracking data. `BallStatusTimeline` gives each video frame the
status of the latest tracking frame. There is no play outside the periods, so
these frames are `dead` whatever the provider says:

- before the first tracking frame and after the last;
- between two tracking frames of different periods, when half-time is missing
  from the data;
- in period 0, if any frame has a higher period. TRACAB flags some half-time
  frames alive. Where every frame is period 0, only the status counts.

This differs from `ball_status` in Fused Data, which is the provider's own value.
If a source has no periods and no frames for half-time, the last status before
half-time covers the break.

## File Format

### CSV

Standard comma-separated values with header row. Null values are empty strings.

### JSON

Array of objects, one per row of the CSV. Null values are JSON `null`.

## Implementation Notes

- `load_project_annotations` + `write_fused_export` / `write_annotations_only`
  are separated from the command handlers so tests can drive them with a
  plain connection and no SQLite singleton
- Unique players and attributes are collected via `BTreeSet` for deterministic column ordering
- Frame-to-time conversion in both exports goes through `VideoClock` (see
  Annotation Matching Logic)
