# Performance Benchmarking (Live Overlay Pipeline)

A built-in, zero-overhead-when-off harness for measuring the 2D pitch overlay
pipeline (the `PitchCanvas` RAF loop) and the re-render pressure of the heavy
panels during playback. Use it to **establish a baseline before optimizing** —
the project rule is no micro-optimization without a before/after number.

## What it measures

| Metric                  | Source                    | Reading                                                                                                                           |
| ----------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `pitch RAF`/s           | `recordTick('pitchRaf')`  | RAF ticks per second — the display-refresh ceiling (~60).                                                                         |
| `pitch work`/s          | `recordTick('pitchWork')` | RAF ticks that actually recomputed overlays = **effective overlay fps** during playback. ~0 when paused (the loop early-returns). |
| `marking` ms            | `measure('marking', …)`   | Mean cost of the defensive-marking classifier per **data** frame.                                                                 |
| `<Component> commits`/s | `useRenderCounter(name)`  | DOM commits/s of `PitchCanvas`, `VideoPanel`, `TimelinePanel`.                                                                    |
| `heap` MB               | `performance.memory`      | Current / peak JS heap. Watch for monotonic growth over a long clip (leak).                                                       |

Implementation: `src/lib/perf.ts` (collector), `src/hooks/useRenderCounter.ts`,
`src/shared/components/PerfHud.tsx` (overlay). State is module-level, never in a
store, so **reading the numbers never re-renders the tree being measured**.

## Running a benchmark

1. Launch the app with real tracking data loaded (`npm run tauri:dev`).
2. Open a project, enable an overlay-heavy configuration on the 2D pitch
   (Marking + Formation + Voronoi + Trails all on) with a full 22-player frame.
3. Toggle the HUD: **Ctrl+Alt+P** (bottom-right). Or, from the DevTools console:
   `window.dbpPerf.enable()` then `window.dbpPerf.snapshot()`.
4. **Play** the video and let it run ~30 s so the rolling averages settle.
5. Record the HUD figures (see template). Toggle off with Ctrl+Alt+P when done.

Probes are guarded by a single boolean; when disabled they are a no-op, so the
instrumentation can stay in the hot path in release builds.

## Report template

Fill this in for each run so results are comparable (matches the review's
required benchmark fields):

```
Machine:            e.g. MacBook Pro M3, 18 GB, macOS 15.1
Data scale:         N frames, M players
Sampling rate:      tracking Hz (nominal, from Import Data Quality) / video fps
Overlays enabled:   marking, formation, voronoi, trails, hull, …
Playback speed:     1.0×

pitch RAF /s:       ___   (expect ≈ monitor refresh)
pitch work /s:      ___   (effective overlay fps under load)
marking ms:         ___
PitchCanvas commits/s:  ___
VideoPanel commits/s:   ___
TimelinePanel commits/s: ___
heap (cur / peak):  ___ / ___ MB   (over a 5-min clip)
```

## Interpreting results

- **`pitch work`/s well below `pitch RAF`/s** while playing → overlay work is
  being skipped/dropped (data-frame gating or heavy compute), i.e. the overlay
  is not keeping up. If they match near the refresh rate, the loop is healthy.
- **High `commits`/s on `VideoPanel`/`TimelinePanel` during playback** (e.g.
  matching the frame update rate) → the playhead time update is re-rendering the
  panel tree every frame. That is the first thing to fix (memoize / move the
  high-frequency value out of the rendered tree) — but only after you've
  captured the number here.
- **`marking` ms** climbing with player count → the classifier, not React, is
  the bottleneck; optimize the algorithm, not renders.
- **`heap` peak growing without bound** over a long clip → a retained-node or
  listener leak; capture a DevTools heap snapshot to locate it.

Only pursue an optimization when a metric here is demonstrably bad, and re-run
the same scenario afterward to confirm the before/after delta.
