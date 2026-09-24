# Export System

Data export for fused tracking+annotation data, native provider events,
annotation-only exports, and Pitch Panel media.

## Overview

**Rust implementation:** `src-tauri/src/commands/export.rs`
**Frontend dialog:** `src/features/export/components/DataExportDialog.tsx`

The manual export choices depend on the active data source:

| Active data source               | Visible export formats                   |
| -------------------------------- | ---------------------------------------- |
| Legacy processed CSV             | Fused Data; Annotations Only             |
| F24/F7 + TRACAB                  | Fused Data; Event Data; Annotations Only |
| Match XML + TGV (10 Hz or 25 Hz) | Fused Data; Event Data; Annotations Only |

**Fused Data** contains tracking frames with matched annotations and, for
native provider datasets, the provider events synchronized to each frame.
**Event Data** is the consumer-facing event projection with optional canonical
DataBallPy/DataBallPro fields. **Annotations Only** contains pure annotation
data.

Standalone provider tracking is not offered as a manual format because native
tracking is already represented by Fused Data and automatically materialized
as project-root `tracking_data.csv`.

All support **CSV** and **JSON** output formats.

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
- provider/period clocks, absolute RFC 3339 datetime, ball state;
- streaming ball velocity and acceleration;
- synchronized DataBallPy-compatible and DataBallPro event columns;
- dataset, canonical frame, and export-schema lineage.

### Event projection

- one row per raw provider event, including unmapped events;
- `databallpy_event` contains only the five pinned compatible types;
- `databallpro_event` contains the extended nine-type vocabulary;
- nullable canonical actors, outcome, coordinates, receiver/opponent,
  synchronization, facets and provenance;
- `canonical_event_id` links normalized events to synchronization and Fused
  Data;
- `facets_json` and `provenance_json` are the final two columns.

Provider/debug lineage fields `dataset_id`, `export_schema_version`,
`sync_method`, `raw_payload_json`, `semantic_profile`, `normalization_version`
and `source_event_id` remain internal and are not repeated in Event Data rows.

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

| Column                                    | Source                                          | Description                                                        |
| ----------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------ |
| `Frame`                                   | `frame.frame_id`                                | Tracking frame ID                                                  |
| `Timestamp_Absolute`                      | `absolute_timestamp_ms`, else `frame.timestamp` | Provider wall clock, or the relative time when the source has none |
| `Timestamp`                               | `frame.timestamp`                               | Relative timestamp (epoch-subtracted)                              |
| `source`                                  | active provider dataset                         | Tracking origin: `opta`, `tracab`, or external `csv`               |
| `Ball_X`, `Ball_Y`, `Ball_Z`              | `frame.ball`                                    | Ball coordinates                                                   |
| `{Side}_{Jersey}_X`, `{Side}_{Jersey}_Y`  | native `frame.players[]`                        | Native coordinates by shirt number                                 |
| `{Team}_{Player}_X`, `{Team}_{Player}_Y`  | legacy `frame.players[]`                        | Pre-pipeline player coordinates                                    |
| `{Attribute}`                             | `frame.attributes`                              | Custom tracking attributes                                         |
| `ball_vx`, `ball_vy`, `ball_velocity`     | native ball finite differences                  | Velocity components and magnitude                                  |
| `ball_ax`, `ball_ay`, `ball_acceleration` | native ball finite differences                  | Acceleration components and magnitude                              |
| `Annotation_Category`                     | matched annotations                             | Annotation category                                                |
| `Annotation_Subcategory`                  | matched annotations                             | Annotation subcategory                                             |
| `Annotation_Label`                        | matched annotations                             | Annotation label                                                   |
| `Annotation_Notes`                        | matched annotations                             | Annotation notes                                                   |
| `databallpy_event`                        | synchronized native events                      | Compatible event types on this frame                               |
| `event_id`                                | synchronized native events                      | First DataBallPy-compatible event ordinal                          |
| `sync_certainty`                          | synchronized native events                      | Confidence for that compatible event                               |
| `databallpro_event`                       | synchronized native events                      | Extended event types on this frame                                 |
| `databallpro_event_ids`                   | synchronized native events                      | Canonical event IDs on this frame                                  |

The synchronized-event and ball-motion columns are present only for an active
native provider dataset. `event_id` and `sync_certainty` refer to the first
DataBallPy-compatible event named in `databallpy_event`; extended-only events
remain represented by `databallpro_event` and `databallpro_event_ids`. Legacy
CSV Fused Data retains its established schema.

### Timestamp Columns

- **`Timestamp_Absolute`**: The source's own wall-clock time, taken from `provider_frame_metadata.absolute_timestamp_ms`. Sources that record no wall clock (a CSV with relative seconds) repeat the relative timestamp here.
- **`Timestamp`**: The stored relative timestamp (original minus epoch). Smaller numbers, avoids floating-point precision issues.

### Annotation Matching Logic

For each tracking frame, the export determines which annotations are active:

```
1. Convert tracking timestamp to video time:
   T_video = (T_data - syncOffset) / driftRate

2. Convert video time to video frame:
   video_frame = round(T_video × fps)

3. Check each annotation:
   point annotation: video_frame == annotation.start_frame
   range annotation: start_frame <= video_frame < end_frame
   → annotation is active for this tracking frame
```

Multiple annotations can be active simultaneously — their values are pipe-joined (e.g., `"Attack|Defense"`).

### Export Parameters

The export command receives these parameters:

| Parameter        | Source                 | Description                          |
| ---------------- | ---------------------- | ------------------------------------ |
| `project_id`     | Project metadata       | Filter annotations and tracking data |
| `sync_offset_ms` | `project.syncOffsetMs` | Sync offset in milliseconds          |
| `drift_rate`     | `project.driftRate`    | Clock drift rate                     |
| `video_fps`      | `playbackStore.fps`    | Video frame rate                     |

## Annotations-Only Export

Exports annotations without tracking data. Simpler structure with just annotation fields.

## File Format

### CSV

Standard comma-separated values with header row. Null values are empty strings.

### JSON

Array of objects, one per tracking frame (fused) or annotation (annotations-only). Null values are JSON `null`.

## Implementation Notes

- The `execute_export` function is separated from the Tauri command handler for testability
- Player column names use the format `{TeamId}_{PlayerId}_X/Y` unless the player ID already starts with the team ID
- Unique players and attributes are collected via `BTreeSet` for deterministic column ordering
- Annotations are pre-fetched from SQLite and filtered in Rust for efficiency
