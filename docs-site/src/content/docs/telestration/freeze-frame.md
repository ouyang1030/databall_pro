---
title: 'Freeze-Frame Drawing'
description: 'Insert a held frame into the timeline and draw on it without cutting into playback.'
---

<!-- TODO(screenshot): Timeline showing an inserted hold segment -->
<!-- TODO(screenshot): The frozen frame with drawings on it -->

## Freeze-Frame Drawing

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

## Building a Sequence on a Freeze

Drawings on a freeze enter **one after another**, not all at once — the
broadcast move that lets you talk through a moment step by step: the first
arrow draws itself in, then the zone opens, then the label appears.

You get this for free. Each drawing you add to a freeze takes the next slot,
0.3 s behind the one before it. Draw three arrows in the order you want to
explain them and play the freeze.

To re-time one, select it and open the **sparkle** button on its floating
toolbar:

- **Style** — _Generate_ draws the effect in the way that suits its shape (an
  arrow grows from tail to tip, a zone opens from its centre, a player ring
  rises off the grass); _Fade_ simply fades it in; _None_ makes it appear
  instantly.
- **Entrance duration** — how long the animation takes.
- **Delay** — how long it waits after the freeze starts. This is the control
  that sets the order: give your drawings 0 s, 0.7 s, 1.4 s and they arrive in
  that order.
- **Replay entrance** — plays the animation again so you can check the timing
  while still paused.

If a delay plus its duration runs past the end of the freeze, the field warns
you and the entrance is sped up to finish in time rather than being cut off —
though the clearer fix is usually a longer freeze.

The exported file shows exactly the sequence you previewed. Drawings made
outside a freeze, and any drawing from a project saved before this feature
existed, keep their previous behaviour unless you give them an entrance.
