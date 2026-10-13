# sync-label

A frame-by-frame tracking viewer for placing the ground-truth labels that grade
event ↔ tracking synchronization (`openspec/changes/add-trajectory-event-sync`).
It shows provider data only — never a synchronization result — so labels stay
blind to every method being graded.

## Use

1. Draw the sample for a match (fixed seed, reads only the raw F24 file):

   ```bash
   python3 tools/sync-label/draw_label_sample.py <match>/opta_f24.xml <match>/label_sample.csv
   ```

2. Close the project in the app (DuckDB allows one process), then export the
   tracking windows around each sampled event:

   ```bash
   python3 tools/sync-label/export_label_bundle.py <project dir> <match>/label_sample.csv <match>/label_bundle.json
   ```

   The project must have been imported with the current app version; older
   imports have no raw event table.

3. Open `tools/sync-label/sync-label.html` in a browser and load the bundle.
   Confirm each action on video first, then find its frame here.

4. Export the CSV when done, or at any point: it is the record. Progress is
   also kept in the browser's local storage per match, and an exported CSV can
   be re-imported to continue.

## What to label

The rules are in [annotation-protocol.md](./annotation-protocol.md). In short: _start_ is the first frame the ball leaves the highlighted player
(pass, clearance, shot) or the first frame that player touches it (recovery,
interception, tackle, take-on). Passes marked `+终止` also get a _first
contact_ (frame and player — click the player on the pitch) and a
_termination_. A first contact left without a player means the ball went out of
play untouched; it is exported with the note `out_of_play`.

## Reading the output

`labels_<match id>.csv` has the columns
`source_event_id,endpoint,frame_id,frame_id_max,actor_id,note` and is read by
`src-tauri/src/sync/bench.rs` through `DBP_SYNC_LABELS`. Bundles and labels are
match data and stay outside the repository.
