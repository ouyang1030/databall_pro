---
title: 'Freeze-Frame Drawing'
description: 'Insert a held frame into the timeline and draw on it without cutting into playback.'
---

<!-- TODO(screenshot): Timeline showing an inserted hold segment -->
<!-- TODO(screenshot): The frozen frame with drawings on it -->

## Freeze-Frame Drawing (定格绘图)

Embed an annotated frozen frame directly into your clip's timeline:

1. **Pause** the video on the moment you want to analyse.
2. **Draw** any effect from the library. The first drawing on a paused frame
   automatically creates a _freeze_ at that frame (default 3 seconds); further
   drawings on the same frame join it.
   **Move player** (Tactics) is designed for freezes: press a detected player
   and drag to the proposed position. Releasing creates a static transparent
   copy at the target plus a red arrow from the original position. The captured
   player is stored with the effect, so it stays unchanged during playback and
   export. The capture removes connected grass and pitch markings while
   preserving and lightly sharpening white and coloured kit details on the
   video's native pixel grid, without a second smoothing pass. Its arrow uses
   the same visual treatment as Basic Arrow at a smaller width, always includes
   a compact shine that moves slowly, then quickly, then slowly, and stops just
   before the pasted player instead of covering them. The shine continues to animate
   during playback, paused editing, and export.
3. **Adjust the freeze duration** from the amber freeze block on the
   timeline, or from the _Freeze duration_ field in the effect properties.
4. **Play**: playback freezes on that frame for the chosen duration with
   your drawings shown, then resumes automatically. Press Space during a
   freeze to stop there and keep editing; scrubbing skips the freeze.
5. **Export**: burn-in export produces a video that matches the preview —
   the output is longer than the source by the total freeze time, and audio
   is silent during freezes. The save dialog suggests
   `<source-name>_databallpro.mp4` by default.

Each drawing on a freeze offers three visibility scopes in its properties:

- **This freeze only** (default) — shown only while the frame is held.
- **Freeze + afterwards** — also stays on screen for an editable time window
  after playback resumes.
- **Whole clip** — detaches the drawing from the freeze.

Clicking a freeze block on the timeline jumps back to that exact frame for
further editing. Deleting a freeze removes its drawings too (one Undo
restores everything). Clips without freezes export exactly as before.
