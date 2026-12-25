# Performance Benchmarking

Measure before you optimize. The app has a small display for the 2D pitch and the panels that
render most. It costs nothing while it is off.

## Measure

1. Open a project with tracking data in `npm run tauri:dev`.
2. On the Pitch, switch on Marking, Formation, Voronoi and Trails.
3. Press **Ctrl + Alt + P**. In a development build, the console has it too:
   `window.dbpPerf.enable()`, then `window.dbpPerf.snapshot()`.
4. Play for about 30 seconds and write down the numbers, with the computer, the number of
   players, and the rates of tracking and video.
5. Repeat exactly the same after your change.

Rust runs without optimization in `tauri:dev`, except DuckDB and the libraries an import uses
(`[profile.dev.package]` in `src-tauri/Cargo.toml`). This display measures only the frontend; for
times in Rust, use `npm run tauri dev -- --release`.

## Read the numbers

| Line                  | Means                                                             | If it is bad                                                                                          |
| --------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `pitch RAF`           | How often the screen asks for a picture, usually 60/s             |                                                                                                       |
| `pitch work`          | How often the overlays were computed; about 0 when paused         | Far below `pitch RAF` while playing: the overlays cannot keep up                                      |
| `marking`             | Time to compute Marking for one tracking frame                    | It grows with the players: improve the calculation, not the rendering                                 |
| `<Component> commits` | How often `PitchCanvas`, `VideoPanel` or `TimelinePanel` rendered | As often as the frames change: the playhead's time renders the whole panel. Read it lower in the tree |
| `heap`                | JavaScript memory, now and at most; `n/a` except on Windows       | It grows over a long clip: something is not released                                                  |

The code is in `src/lib/perf.ts`, `src/hooks/useRenderCounter.ts` and
`src/shared/components/PerfHud.tsx`. The numbers are not in a store, so that showing them does
not render what is measured.
