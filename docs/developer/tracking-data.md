# Tracking Data

Tracking data import, storage, normalization, and synchronization with video.

## Overview

Tracking data (player positions, ball position, custom attributes) is imported from CSV files, stored in DuckDB for high-performance analytics, and synchronized with video playback via configurable offset and drift parameters.

**Rust commands:** `src-tauri/src/commands/tracking.rs`
**Frontend store:** `src/shared/stores/trackingStore.ts`
**Sync utilities:** `src/features/sync/utils/interpolation.ts`

## Import Flow

```
CSV File
  → parse_csv_tracking()           # Parse CSV rows into TrackingFrame[]
  → Compute SHA-256 hash           # Detect duplicate imports
  → Calculate tracking_epoch       # Earliest timestamp in dataset
  → Normalize timestamps           # Subtract epoch from all timestamps
  → Store in DuckDB                # High-performance columnar storage
  → Save epoch to project.sqlite   # Persist epoch for export reconstruction
```

### Epoch Normalization

Raw tracking data often has Unix timestamps (e.g., `1680000000.123`). These large float64 values lose precision in arithmetic operations.

**Solution:** Subtract the minimum timestamp (epoch) from all values:

```
tracking_epoch = min(all timestamps)
stored_timestamp = original_timestamp - tracking_epoch
```

Now stored timestamps are small numbers starting near 0, preserving precision.

The epoch is saved in `project.sqlite` and added back during export to reconstruct absolute timestamps.

### Duplicate Detection

Each import computes a SHA-256 hash of the CSV file. If the hash matches the previously imported file, the import is skipped to avoid duplicating data.

## Storage: DuckDB

Tracking data uses DuckDB (not SQLite) because:

- Columnar storage is efficient for analytics queries
- Fast aggregation over thousands of frames
- Handles large datasets (millions of rows) without performance degradation

**Location:** In-memory DuckDB instance, managed by `src-tauri/src/db/duckdb.rs`

## Data Model

### `TrackingFrame`

```rust
struct TrackingFrame {
    frame_id: i64,
    timestamp: f64,        // Relative (epoch-subtracted)
    ball: Option<BallPosition>,
    players: Vec<PlayerPosition>,
    attributes: HashMap<String, f64>,
}
```

### `PlayerPosition`

```rust
struct PlayerPosition {
    team_id: String,
    player_id: String,
    x: f64,
    y: f64,
}
```

## Sync Parameters

Two parameters align tracking data with video:

| Parameter    | Units   | Default | Description                        |
| ------------ | ------- | ------- | ---------------------------------- |
| `syncOffset` | seconds | 0       | Time offset between data and video |
| `driftRate`  | ratio   | 1.0     | Clock rate difference compensation |

### Sync Formula

```
T_data = T_video × driftRate + syncOffset
```

Inverse (for export):

```
T_video = (T_data - syncOffset) / driftRate
```

### Alignment

`alignToCurrentVideoTime(videoTimestamp, targetDataTimestamp?)` sets the offset so that a specific data timestamp aligns with the current video position:

```
syncOffset = T_data - T_video × driftRate
```

If no `targetDataTimestamp` is provided, it defaults to the first frame's timestamp (Scene A alignment).

Parameters are persisted to `project.sqlite` via `updateProjectSyncOffset`.

## Frame Lookup

`getFrameAtTime(videoTimestamp)` retrieves tracking data for a given video time:

1. Apply sync formula: `targetTime = videoTimestamp × driftRate + syncOffset`
2. Call `getInterpolatedFrame(frames, targetTime, options)` which:
   - Binary searches for the nearest frame
   - Interpolates between adjacent frames for smooth visualization
   - Applies configurable smoothing windows (200ms players, 300ms ball)

## Gap Detection

`detectDataGaps(projectId)` identifies intervals where tracking data is missing. Gaps are displayed as yellow markers on the timeline via the `GapLayer` component.

## Frontend Store: `useTrackingStore`

See [State Management → useTrackingStore](./state-management.md#usetrackingstore-srcsharedstorestrackingstorets) for the full state catalog.

Key initialization flow on project open:

1. `resetTracking()` — Clear previous data
2. `initFromProject(project)` — Set sync offset and drift rate from project metadata
3. `loadFullTrackingData()` — Load frames from DuckDB, detect gaps
