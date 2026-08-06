---
title: 'CSV Format Specification'
description: 'Column-by-column reference for the canonical databallpy-format tracking CSV.'
---

## CSV Format Specification (databallpy format)

The tracking data CSV uses a **wide format** — one row per frame, with columns for every coordinate. The parser auto-detects columns by name pattern.

### Required Column

| Column Name           | Description                             |
| --------------------- | --------------------------------------- |
| `frame` or `frame_id` | Frame number (integer). **Must exist.** |

### Timestamp Column (optional but recommended)

One of the following column names is recognized as the timestamp:

| Column Name | Description                                                       |
| ----------- | ----------------------------------------------------------------- |
| `datetime`  | ISO 8601 datetime string, e.g. `2023-11-11 19:00:09.040000+01:00` |
| `timestamp` | Float (seconds) or ISO datetime string                            |
| `time`      | Float (seconds) or ISO datetime string                            |

If no timestamp column is found, timestamps are estimated at 25 Hz (`frame_id × 0.04`).

### Ball Columns (optional)

| Column Name | Description                  |
| ----------- | ---------------------------- |
| `ball_x`    | Ball X coordinate            |
| `ball_y`    | Ball Y coordinate            |
| `ball_z`    | Ball Z coordinate (optional) |

### Player Columns (optional)

Player columns follow the naming pattern `{team}_{playerNumber}_{axis}`:

| Pattern      | Example     | Description                      |
| ------------ | ----------- | -------------------------------- |
| `home_{N}_x` | `home_1_x`  | Home team player N, X coordinate |
| `home_{N}_y` | `home_1_y`  | Home team player N, Y coordinate |
| `away_{N}_x` | `away_16_x` | Away team player N, X coordinate |
| `away_{N}_y` | `away_16_y` | Away team player N, Y coordinate |

- `{team}` must be `home` or `away` (case-insensitive)
- `{N}` is the player number (any integer)
- `{axis}` must be `x` or `y`

### Additional Columns

Any column that does not match the patterns above is preserved as an **attribute** and stored alongside each frame. These attributes appear in the fused data export.

### Example CSV

```csv
frame,datetime,ball_x,ball_y,ball_z,home_1_x,home_1_y,home_2_x,home_2_y,away_1_x,away_1_y
0,2023-11-11 19:00:09.040000+01:00,0.11,0.16,0.0,-46.01,1.15,-30.5,12.3,13.65,4.11
1,2023-11-11 19:00:09.080000+01:00,0.15,0.18,0.1,-45.98,1.20,-30.4,12.4,13.70,4.15
2,2023-11-11 19:00:09.120000+01:00,0.20,0.22,0.08,-45.90,1.25,-30.3,12.5,13.75,4.20
```

### Parsing Notes

- `NaN` values and empty cells are skipped (players/ball missing for that frame)
- Duplicate frames (same `frame_id`) are automatically deduplicated
- Any sampling rate is supported (10 Hz, 25 Hz, etc.)
- Column order does not matter — detection is by column name only
