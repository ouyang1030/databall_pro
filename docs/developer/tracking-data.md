# Tracking Data

Tracking data import, storage, normalization, and synchronization with video.

## Overview

Tracking data (player positions, ball position, custom attributes) is imported from CSV files, stored in DuckDB for high-performance analytics, and synchronized with video playback via configurable offset and drift parameters.

**Rust commands:** `src-tauri/src/commands/tracking.rs`
**Frontend store:** `src/shared/stores/trackingStore.ts`
**Sync utilities:** `src/features/sync/utils/interpolation.ts`

## Source Ownership and Isolation

Provider CSV tracking and video AI detections are separate data products even
though their player rows share the physical `tracking_frames` table:

| Data product                                 | Scope           | Coordinates          | Consumers                                              |
| -------------------------------------------- | --------------- | -------------------- | ------------------------------------------------------ |
| Provider CSV (`source = 'csv'`)              | Project         | Field metres         | Pitch, formation, team centre, sync, analytics, export |
| AI detections (`source IN ('ai', 'ai-raw')`) | Project + video | Pixel bounding boxes | Telestration tracking and VFX                          |

`load_imported_tracking_data` and `get_frame_at_timestamp` are provider-only.
The frontend `trackingStore.frames` cache therefore never contains AI rows.
AI availability and detections must use the existing video-scoped commands
(`has_ai_tracking_for_video` and `get_ai_detection_frames_for_video`).

The provider ball belongs only to `ball_positions`. An AI detection whose class
is `ball` remains in the selected video's pixel detection stream; it must not
populate `TrackingFrame.ball` without an explicit camera calibration and fusion
policy.

CSV re-import replaces only provider rows and provider-owned ball, metadata,
and gap rows. It intentionally preserves all video-scoped AI rows and tracking
checkpoints.

Import/load diagnostics keep units explicit:

- `csv_player_rows`: one row per player per frame;
- `csv_distinct_frames` / `assembled_frames`: unique provider frames;
- `csv_ball_rows` and `csv_ball_coverage`: provider ball availability;
- per-video `ai` / `ai-raw` row counts, logged separately and excluded from
  Pitch.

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

Each import computes a SHA-256 hash of the CSV file, but a hash match alone is
not sufficient to skip parsing. The saved provider-import version must also
match the current importer, and the persisted dataset must pass a lightweight
integrity check. In particular, a CSV declaring `ball_x` and `ball_y` is rebuilt
when `ball_positions` is empty. This lets parser/storage fixes repair an
unchanged source file.

Provider replacement is staged before it becomes visible:

1. append players, balls and metadata into temporary DuckDB tables;
2. validate player-row, player-frame, ball-row and metadata-row counts against
   the parsed dataset;
3. replace the active provider rows in one transaction;
4. update the SQLite hash, epoch and importer version only after the swap
   succeeds.

An append, validation or constraint failure therefore leaves the last
known-good provider dataset intact. Replacement remains source-scoped and does
not clear AI tracking or AI checkpoints produced for any project video.

### Replacing provider data from Pitch

Pitch is a native CSV drop target in both states:

- with no provider frames loaded, dropping one `.csv` starts the initial import;
- with provider frames loaded, dropping one `.csv` opens a replacement
  confirmation before the importer is called.

The confirmation names the replacement file, reports the currently loaded
provider-frame count, and makes the source boundary explicit: provider tracking
is replaced, while video AI tracking and telestration effects are preserved.
Non-CSV drops are rejected without changing data.

During validation/import, an overlay blocks Pitch editing but leaves the current
Pitch visible. The tracking store keeps this status active through the
provider-frame reload, so the overlay only clears once Pitch is rendering the
new dataset. Existing sync offset and drift values are retained because a
replacement may share the same timeline; the confirmation reminds the user to
review sync when the new CSV uses a different timeline.

## Storage: DuckDB

Tracking data uses DuckDB (not SQLite) because:

- Columnar storage is efficient for analytics queries
- Fast aggregation over thousands of frames
- Handles large datasets (millions of rows) without performance degradation

**Location:** Project-local `project-tracking.duckdb`, managed by
`src-tauri/src/db/duckdb.rs`

## Data Model

### `TrackingFrame`

```rust
struct TrackingFrame {
    frame_id: i64,
    timestamp: f64,        // Relative (epoch-subtracted)
    ball: Option<BallPosition>,
    players: Vec<PlayerPosition>,
    // Flattened (#[serde(flatten)]) extra CSV columns, e.g. team_possession,
    // ball_status, period_id. Kept as strings — categorical, not numeric.
    attributes: HashMap<String, String>,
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

### Categorical attributes survive interpolation

`x/y` positions are interpolated, but the flattened frame **attributes**
(`team_possession`, `ball_status`, `period_id`, …) are **categorical** and must
not be averaged. Both the smoothed and linear paths in `interpolation.ts` carry
the attributes through from the **nearest source frame** (spread the base frame,
then override `players` / `ball` / `timestamp`).

This is load-bearing: the marking team detection reads `team_possession` and the
dead-ball fades read `ball_status` **off the interpolated frame**. An earlier
version rebuilt a bare `{ frameId, timestamp, players, ball }` object, silently
dropping these keys — which forced marking onto its noisy ball-proximity
fallback and disabled dead-ball handling. Regression-tested in
`interpolation.test.ts` ("preserves frame-level categorical attributes").

## Gap Detection

`detectDataGaps(projectId)` identifies intervals where tracking data is missing. Gaps are displayed as yellow markers on the timeline via the `GapLayer` component.

## Tactical Overlays

The 2D Pitch Panel supports dynamic visual overlays computed directly from player coordinates in the animation loop:

### 1. Convex Hull

- **Algorithm:** Andrew's Monotone Chain algorithm ($O(N \log N)$) implemented in `src/features/pitch/utils/convexHull.ts`. The upper hull iterates the sorted points backward in place (no array copy).
- **Exclusion:** Goalkeepers are excluded from the hull computation.
- **Visuals:** Shaded semi-transparent team polygon (`rgba(..., 0.15)`), dynamic area calculation text centered at the top, and dynamic team dimensions (length and width) bounding the team's extent.
- **Per-frame cost:** all hull/area work is **skipped entirely when the overlay is off** (`showConvexHull`), and each team's hull is computed **at most once per frame**. Because convex-hull membership is invariant under the data→pixel affine transform, `PitchCanvas` hulls in data space (for the shoelace area in m²) and projects those same vertices to pixels for the rendered polygon — instead of running the hull a second time. See `computePolygonArea` and the `projectRaw` reuse in `PitchCanvas.tsx`.

### 2. Voronoi Diagram

- **Algorithm:** Sutherland-Hodgman polygon clipping (each cell starts as the pitch bounding box and is clipped by the perpendicular bisector against every other player) implemented in `src/features/pitch/utils/voronoi.ts`.
- **Inclusion:** Goalkeepers are included in the Voronoi cell calculation.
- **Visuals:** Pitch is segmented into cells closest to each player, colored by team at low opacity (`0.15`) with thin black borders (`rgba(0, 0, 0, 0.4)`), and clipped to the field dimensions ($105\text{m} \times 68\text{m}$).
- **Per-frame cost:** `clipPolygon` runs $\sim n\,(n-1)$ times per frame (~380 for 22 players) at ~60 fps, so it is kept allocation-light: the half-plane side test (`onPiSide`) and bisector-intersection (`bisectorIntersection`) are **module-level pure functions**, not closures re-created on every call, and each vertex's inside/outside test is computed once and carried to the next edge. Benchmarked at ~15 µs/frame for a full 22-player pitch.

### 3. Player Velocity Trails

- **Algorithm:** Covers a $0.50$s window with 6 samples at $0.10$s intervals. The leading sample (offset 0) reuses each player's **already-computed current dot position** rather than re-running a smoothed `getFrameAtTime`, so only the **5 past** frames are pre-fetched. Distance and time difference filter out players moving slower than $0.8\text{ m/s}$ (slow walks or noise).
- **Visuals:** Renders a series of 5 overlapping tapering circles with decreasing radius and opacity behind the player using the team's color, plus an instantaneous velocity arrow. This visualizes both the running direction (the trailing path) and the speed (longer trailing distance corresponds naturally to higher velocity).
- **Per-frame cost:** the trail circles and arrow set their z-order **once on creation** (see _Layer Stacking Order_), not every frame — for 22 players that removes ~132 `moveToBottom()` layer reorders per frame at ~60 fps.

### 4. Formation Detection

Detects each team's tactical formation (e.g. `4-3-3`) and draws formation lines that connect the **live** players, deforming with play. Goalkeepers are excluded.

**Files:** algorithm in `src/features/pitch/utils/formation.ts`; store wiring in `src/shared/stores/trackingStore.ts`; rendering + recompute trigger in `src/features/pitch/components/PitchCanvas.tsx`.

#### Pipeline

Detection runs over a windowed slice of frames (see _Sliding window_ below) and produces, per team, a label, per-line player counts, a confidence, and a set of **role anchors**:

1. **Normalize direction** — each team is rotated so it always attacks `+x` ("own goal → opponent goal"). Tracking data already has the home team attacking left→right, so home keeps its coordinates and away is mirrored through the origin (`x → -x, y → -y`).
2. **Role normalization (Hungarian + EM)** — players swap positions over time, so anchors are **not** averaged by jersey id. Instead, on each frame the `k` outfield players are centered on their own centroid and matched to `k` persistent role slots via the Hungarian algorithm (`solveAssignment`, $O(k^3)$ with potentials). An EM loop iterates assign → re-average until the slot templates converge. This follows Bialkowski et al. (2014) and makes a slot's average position stable regardless of who occupied it.
3. **Line detection + labelling** — the role anchors' attacking-axis coordinates are clustered into 3 or 4 bands by 1-D k-means (`detectLines`). The split is chosen by preferring a recognized formation from `KNOWN_FORMATIONS` and otherwise requiring a minimum band separation. The label is the per-line counts joined with `-` (`labelFormation`); `confidence` blends band separation with template recognition.

#### Live, per-frame lines

The detected shape is **static** (a learned average), but the drawn lines track the players in real time. Each animation frame, `assignPlayersToLines(anchors, players, isHome)` matches the current outfield players to the learned role slots (the same translation-invariant Hungarian match) and returns a **line index per player**. The canvas groups the live player pixel positions by line and draws a dashed polyline through each group. So the lines connect real players and deform as they move, while the line _structure_ stays the one detected for the current phase.

#### Sliding window + throttled recompute

A whole-match average is unrealistic — formations change by phase. So:

- `recomputeFormation()` windows the frames to a span **centered on the playhead** of width `formationWindowSec` (default `20` → ±10 s; `0` = whole dataset), then calls `computeFormation`.
- The canvas RAF loop triggers a recompute when the playhead has moved more than ~2 s since the last one (also fires on scrubs), deferred via `setTimeout(…, 0)` so the heavy solve never blocks a paint.
- Windowed recomputes run lighter (`maxSamples: 200, maxIterations: 6`); whole-match analysis uses higher quality (`400 / 8`).

#### Dead-ball handling

Players stand in non-tactical positions during throw-ins, free kicks, etc., so
out-of-play frames are kept out of the formation entirely (`isFrameDead(frame)`,
exported from `formation.ts`, reads `ball_status`):

- **Window excludes dead frames** — `recomputeFormation()` filters the windowed
  slice to `!isFrameDead` before solving. Because the window straddles ±10 s, it
  routinely overlaps dead phases; without this the average shape is polluted. If
  too few live frames remain (`< 10`), it keeps the last in-play result instead
  of computing a meaningless dead-ball shape.
- **No detection while dead** — the canvas skips the throttled recompute trigger
  when the current frame is dead.
- **Overlay fades, not hard-cuts** — rendering is gated on `deadBallOpacity > 0`
  (shared `computeDeadBallOpacity` ramp; see _Defensive Marking Network_), and the
  formation lines/label opacity is multiplied by it, so the overlay fades out
  ~1 s after the ball goes dead and fades back in ~2–3 s before the restart,
  matching the marking network.

#### Coordinate / orientation notes

- `homePointsRaw` / `awayPointsRaw` (data coords, GK-excluded) drive the assignment; `homePoints` / `awayPoints` (pixel coords, already flipped) drive the drawing. Both arrays are pushed in lockstep in the player loop, so indices line up.
- The formation label sits in the margin above each team's own half; the side is `team.isHome !== isFlipped`, so labels swap when the pitch is flipped.

### 5. Defensive Marking Network

Estimates dynamic player attention/marking relationships on each frame using a multi-feature cost matrix, Hungarian assignment, three-way classification, and temporal smoothing. Goalkeepers are excluded.

#### Pipeline

1. **Determine Attacking/Defending Teams** — A possession fallback chain feeds a team-level hysteresis filter:
   - **Detection (`detectAttackingTeam`)** — `team_possession` attribute on the frame $\rightarrow$ **ball-proximity with a margin / K-nearest vote** $\rightarrow$ inverting the previous frame's defending team $\rightarrow$ null. Ball proximity no longer trusts the single closest player (which flips teams on a contested ball): it only assigns by proximity when one team's nearest player is at least `BALL_PROXIMITY_MARGIN` (1.5 m) closer; otherwise it takes a majority vote over the `BALL_PROXIMITY_K` (3) nearest players, and defers to the previous frame on a tie.
   - **Hysteresis (in `computeMarking`)** — the rendered defending team only switches after a _different_ detection persists for `TEAM_SWITCH_FRAMES` (5) consecutive frames; otherwise the confirmed team is held. Team-role flips repaint every dot, so this is stricter than the per-defender persistence. State lives in `MarkingState` (`confirmedDefendingTeam` / `pendingDefendingTeam` / `pendingDefendingCount`).
2. **Build Cost Matrix** — A cost matrix of size $D \text{ (defenders)} \times (A + D) \text{ (attackers + dummy columns)}$ is built. The cost combines:
   - Proximity (Euclidean distance normalized to 30m)
   - Goal-side orientation — **geometric**: `depth = (def.x - atk.x) * goalDir` (positive ⇒ defender is between attacker and own goal) blended with the lateral (cross-pitch) offset, so a defender level-but-wide is not counted as cover. `goalDir = defendingIsHome ? -1 : 1`.
   - Velocity similarity (cosine similarity between defender and attacker velocity vectors)
   - Ball-side orientation (cosine between attacker-to-ball and attacker-to-defender vectors)
   - Distance stability (frame-to-frame change in inter-player distance)
3. **Hungarian Assignment** — Reuses `solveAssignment`. Each defender's own dummy null-attacker column is priced at `FREE_COST` (0.7), **on the same $[0,1]$ scale as real pairings** (other defenders' dummy columns get a large penalty so a defender can't steal another's free slot). Because the free cost is normalized, a defender whose best real pairing scores worse than 0.7 (far off, off goal-side) prefers to go free — genuinely-detached defenders are freed _without_ first exhausting the attacker pool.
4. **Three-Way Classification**:
   - **Man Marking** — Defender is goal-side (within the lateral corridor `MAN_LATERAL_MAX`) with a stable gap, **and** either tight ($\le$ `TIGHT_MARK_DISTANCE` = 4m — man even when both are static, like a glued marker) **or** within `MAN_DISTANCE_MAX` (7m, less if crowded) while **mirroring** the attacker (`atkSpeed > MOVE_MIN` and relative velocity `< MIRROR_REL_MAX`). The old `relSpeed < 3.0 m/frame` gate was unreachable (~75 m/s) and effectively ignored velocity; the mirroring gate operates in real per-data-frame units.
   - **Zonal Marking** — Defender holds his zone (displacement `< ZONAL_DISPLACEMENT_MAX`), is goal-side of a nearby attacker, but is **not** mirroring that attacker's movement.
   - **Free/Covering** — Defender is assigned to a dummy null column, or has **no attacker within `ZONAL_COVER_MAX`** (18m).
5. **Set-Piece Crowding Handling** — Scales down the marking distance threshold by $0.6$ and increases the temporal persistence window by $+2$ frames if penalty box player density exceeds $0.015 \text{ players/m}^2$.
6. **Temporal Smoothing** — Uses a `MarkingState` struct to track classification history. A raw classification must persist for $\ge 3$ consecutive frames ($\ge 5$ frames if crowded) before it is promoted to the stable state.

#### Recompute gating (data-frame, not RAF)

The RAF loop runs at ~60 fps but the underlying data is ~25 fps, so `computeMarking` is gated on `frame.frameId` changing — the classifier runs **once per data frame** and the result is cached and reused on intervening render frames (`lastMarkingFrameIdRef` / `lastMarkingResultRef` in `PitchCanvas.tsx`). This makes the persistence counters above measure real ~40 ms frames (not ~16 ms render frames, which made classes flip ~3× too fast) and gives the velocity features a meaningful `dt`.

The cached result only carries _classification_ (defender/attacker ids + type); the overlay **geometry is re-projected every RAF from the live interpolated dot positions**. `PitchCanvas` builds a `livePos` map (`teamId-playerId` → projected pixel coords) from the interpolated `frame.players` and draws each halo/line from those coordinates, falling back to the assignment's stored data-frame coords only if a dot is missing this frame. This keeps halos and connecting lines glued to the smoothly-moving dots between data frames instead of snapping to the stale per-data-frame coordinates.

#### Dead-ball fade

`computeDeadBallOpacity(frames, frame)` returns an opacity ramp from `ball_status`: full while alive, fading to 0 over ~1 s after the ball goes dead, and fading back to 1 over the ~3 s → 2 s window before the next restart. Marking lines/halos and the formation overlay both multiply their opacity by this value (and skip rendering once it reaches 0). This is the shared dead-ball behavior referenced by _Formation → Dead-ball handling_.

#### Visuals

- **Man Marking** — Solid line connecting defender to attacker, and a solid semi-transparent halo (radius 1.5x player radius) under the defender.
- **Zonal Marking** — No line. A dashed circle/halo (radius 1.6x player radius) around the defender representing zonal coverage.
- **Free/Covering** — No lines, no halos.

### 6. Layer Stacking Order

To prevent overlapping visual artifacts and maintain readability, dynamic
elements are sunk below the player dots via `.moveToBottom()`. Two strategies
coexist on the same Konva layer:

- **Re-sunk every frame** (these recompute geometry per frame and re-establish
  their order on each pass), from first call to last:
  1. Area calculation text (`areaTextNode.moveToBottom()`)
  2. Team Dimensions (`group.moveToBottom()`)
  3. Convex Hulls (`node.moveToBottom()`)
  4. Voronoi cells (`node.moveToBottom()`)
  5. Formation lines (`conn.moveToBottom()`)
- **Sunk once, on node creation only** — player trail circles + velocity arrows,
  and the marking lines/halos. These nodes persist, so re-applying `moveToBottom`
  every RAF only churned the layer's child order for no benefit. Because the
  every-frame group above keeps re-sinking beneath them, the create-once nodes
  settle just under the players, and the player dots (never sunk) stay on top.
- Net order, bottom to top: every-frame overlays (Formation / Voronoi / Convex
  Hulls / Team Dimensions / Area Text) $\rightarrow$ create-once overlays (Player
  Trails, Marking) $\rightarrow$ Players and Ball (topmost).

## Event Attribution (Event Distribution)

The **Event Distribution** dialog plots primary events (`pass`, `shot`,
`dribble`, `tackle`) on a schematic pitch. The per-frame attribution logic lives
in `src/features/analysis/utils/eventAttribution.ts` (`findEventInFrame`),
extracted out of `EventDistributionDialog.tsx` so it can be unit-tested
(covered by `EventDistributionDialog.test.tsx`).

`findEventInFrame(frame, eventKey, playerAttrKeys, otherAttrKeys)` resolves an
event's type, location, team, and (optionally) player from one frame:

1. Read the event type from `eventKey` (e.g. `databallpy_event`); ignore values
   outside the four known types.
2. **Player from an id attribute** — scan `playerAttrKeys` then `otherAttrKeys`
   for a value matching a `playerId` in the frame; use that player's position
   and team. This is the precise path when the data names the actor.
3. **Ball-position fallback with team attribution** — when no player attribute
   matches, place the event at the ball and infer the team:
   - `shot` → team by pitch side (`ball.x > 0 ? Home : Away`).
   - `pass` / `dribble` → team from `team_possession`.
     Then pick the **closest player on that team** to the ball (falling back to the
     globally closest player if the team has none nearby). This replaced a naive
     "globally closest player" attribution that frequently credited the wrong team
     during contested moments.
4. **Absolute fallback** — first player, else origin with `teamId: 'unknown'`.

## Frontend Store: `useTrackingStore`

See [State Management → useTrackingStore](./state-management.md#usetrackingstore-srcsharedstorestrackingstorets) for the full state catalog.

Key initialization flow on project open:

1. `resetTracking()` — Clear previous data
2. `initFromProject(project)` — Set sync offset and drift rate from project metadata
3. `loadFullTrackingData()` — Load frames from DuckDB, detect gaps
