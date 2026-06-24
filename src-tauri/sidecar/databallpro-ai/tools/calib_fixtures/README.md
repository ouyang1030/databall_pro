# Calibration evaluation fixtures

Drop hand-labelled ground-truth frames here, then run:

```bash
python tools/eval_calibration.py
```

## Adding a fixture

For each labelled frame, add **two files** with the same base name:

- `<name>.png` (or `.jpg`) — the source frame, at the **source resolution** the
  calibration runs on (i.e. the video's native pixels, not a UI-scaled canvas).
- `<name>.json`:

  ```json
  {
    "camera_type": "center-circle",
    "correspondences": [
      [px, py, fx, fy],
      ...
    ]
  }
  ```

  - `px, py` — pixel position in the source frame.
  - `fx, fy` — field-metre position on a 105×68 FIFA pitch
    (x: left goal-line → right, y: top touchline → bottom).
  - Provide **≥ 6** well-spread points for a trustworthy ground truth (4 is the
    bare minimum; more points + good spread reduce GT error).

### Suggested `camera_type` tags

Group fixtures so regressions show up per framing:

- `wide-side` — main side-on broadcast (whole pitch-ish)
- `center-circle` — camera tight on the centre circle (the current weak case)
- `penalty-box` — zoomed on a box
- `end-on` / `behind-goal`
- `corner`

Aim for a handful of each, especially `center-circle` and zoomed framings.

## How to label

Use the app's **Manual map** picker to place the visible landmarks on a paused
frame, save, then read the stored correspondences for that keyframe (each is a
`pixelXy` ↔ `fieldXy` pair). Export them into the `correspondences` array above.
Capture the matching source frame (e.g. an `ffmpeg -ss <t> -i clip.mp4 -frames:v 1`
still) as `<name>.png`.

Fixtures are git-ignored by default (they contain broadcast frames) — keep them
local unless you have clearance to commit specific stills.
