# Export System

Data export for fused tracking+annotation data and annotation-only exports.

## Overview

**Rust implementation:** `src-tauri/src/commands/export.rs`
**Frontend dialog:** `src/features/export/components/DataExportDialog.tsx`

Two export modes:

1. **Fused Data** — Tracking frames with matched annotations
2. **Annotations Only** — Pure annotation data

Both support **CSV** and **JSON** output formats.

## Fused Data Export

### Column Structure

| Column                                   | Source                             | Description                           |
| ---------------------------------------- | ---------------------------------- | ------------------------------------- |
| `Frame`                                  | `frame.frame_id`                   | Tracking frame ID                     |
| `Timestamp_Absolute`                     | `frame.timestamp + tracking_epoch` | Original absolute timestamp (Unix)    |
| `Timestamp`                              | `frame.timestamp`                  | Relative timestamp (epoch-subtracted) |
| `Ball_X`, `Ball_Y`, `Ball_Z`             | `frame.ball`                       | Ball coordinates                      |
| `{Team}_{Player}_X`, `{Team}_{Player}_Y` | `frame.players[]`                  | Player coordinates                    |
| `{Attribute}`                            | `frame.attributes`                 | Custom tracking attributes            |
| `Category`                               | matched annotations                | Annotation category                   |
| `Subcategory`                            | matched annotations                | Annotation subcategory                |
| `Label`                                  | matched annotations                | Annotation label                      |
| `Notes`                                  | matched annotations                | Annotation notes                      |

### Timestamp Columns

- **`Timestamp_Absolute`**: The original data timestamp reconstructed by adding `tracking_epoch` back to the stored relative timestamp. Use this when you need the original time from the CSV.
- **`Timestamp`**: The stored relative timestamp (original minus epoch). Smaller numbers, avoids floating-point precision issues.

### Annotation Matching Logic

For each tracking frame, the export determines which annotations are active:

```
1. Convert tracking timestamp to video time:
   T_video = (T_data - syncOffset) / driftRate

2. Convert video time to video frame:
   video_frame = round(T_video × fps)

3. Check each annotation:
   if video_frame >= annotation.start_frame AND video_frame <= annotation.end_frame:
     → annotation is active for this tracking frame
```

Multiple annotations can be active simultaneously — their values are pipe-joined (e.g., `"Attack|Defense"`).

### Export Parameters

The export command receives these parameters:

| Parameter        | Source                  | Description                          |
| ---------------- | ----------------------- | ------------------------------------ |
| `project_id`     | Project metadata        | Filter annotations and tracking data |
| `sync_offset_ms` | `project.syncOffsetMs`  | Sync offset in milliseconds          |
| `drift_rate`     | `project.driftRate`     | Clock drift rate                     |
| `video_fps`      | `playbackStore.fps`     | Video frame rate                     |
| `tracking_epoch` | `project.trackingEpoch` | Epoch subtracted during import       |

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
