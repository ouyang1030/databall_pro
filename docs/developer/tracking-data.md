# Tracking Data

Provider tracking/event import, storage, normalization, and synchronization
with video.

## Overview

Provider data is imported natively in Rust, stored in DuckDB, and synchronized
with video playback. No Python interpreter or DataBallPy installation is
required at runtime. Supported inputs are a processed canonical CSV, Opta
F24/F7 + 25 Hz TRACAB, Opta Match XML + 10/25 Hz TGV, and FIFA EFI.

| `ProviderBundleKind`   | Required selection                                      | Detection contract                                                         |
| ---------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------- |
| `canonical_csv`        | Exactly one `.csv`                                      | Single-file compatibility path                                             |
| `opta_f24_tracab_25`   | F24 XML, F7 XML, TRACAB metadata XML, and TRACAB `.dat` | Filename roles plus matching F24/F7/TRACAB match IDs when present          |
| `opta_match_tgv_10/25` | UTF-16 Match XML and a corresponding TGV `.txt`         | Match IDs must agree; cadence is probed as 100 ms (10 Hz) or 40 ms (25 Hz) |
| `fifa`                 | Event JSON Lines, metadata JSON, and the tracking zip   | Recognised by content; all three must name the same match                  |

`detect_provider_bundle` expands selected directories, but the desktop
multi-file picker normally supplies explicit files. Pitch drag-and-drop accepts
either all the files or the folder that holds them. A selection that is not a
complete supported set, or whose match IDs or cadence conflict, fails preflight
before staging. How each format is recognised is in
[provider-data.md](./provider-data.md#recognising-the-files).

**Rust commands:** `src-tauri/src/commands/provider_import.rs`
**Frontend store:** `src/shared/stores/trackingStore.ts`
**Sync utilities:** `src/features/sync/utils/interpolation.ts`

## Source Ownership and Isolation

Provider datasets and video AI detections are separate data products:

| Data product                                 | Scope           | Coordinates                              | Consumers                                        |
| -------------------------------------------- | --------------- | ---------------------------------------- | ------------------------------------------------ |
| Active provider storage                      | Project         | Real-pitch centre-origin physical metres | QC, synchronization, physical metrics and export |
| Active provider Pitch projection             | Project         | Centre-origin standard 105 × 68          | Pitch, formation and tactical overlays           |
| AI detections (`source IN ('ai', 'ai-raw')`) | Project + video | Pixel bounding boxes                     | Telestration tracking and VFX                    |

Native rows are keyed by `dataset_id` in provider-specific tables. Provider
read commands resolve the one active dataset. `load_tracking_window` and
`load_tracking_extent` are provider-only, so the frontend
`trackingStore.frames` cache never contains AI rows.

### Windowed tracking reads

Pitch never holds a whole match. `load_tracking_extent` returns the dataset's
time span and frame count, and `load_tracking_window(start, end)` returns the
frames in a bounded range plus the frames immediately outside it so
interpolation across a window edge needs no second round trip. The store keeps
at most three 60-second windows resident (`TRACKING_WINDOW_SEC`) and prefetches
the next one once the playhead passes 75 % of the current window; on the
licensed 25 Hz sample that is ~1,500 frames instead of 168,829.
Concurrent callers of `ensureWindowFor` await the same pending request. Pitch
animation export awaits each target window before rendering its frame and
aborts if the active project, dataset, or sync parameters change. When a paused
seek finishes loading, Pitch invalidates its draw cache and redraws at that
playhead time. `getFrameAtTime` returns no frame while that window is absent,
even if interpolation could clamp to a frame in a different resident window;
the canvas hides the previous player nodes until the requested data arrives.

Whole-match questions are answered by queries rather than resident frames:

| Need                    | Command                        |
| ----------------------- | ------------------------------ |
| Match span, frame count | `load_tracking_extent`         |
| Player list             | `load_tracked_players`         |
| One player's positions  | `load_player_track` (heatmaps) |
| Goalkeepers             | `load_tracked_goalkeepers`     |

Events are canonical provider rows read through
`load_active_provider_analysis_data`.
AI availability uses `has_ai_tracking_for_video`. Telestration detection reads
use `load_ai_detection_frame_window(project, video, start_ms, end_ms)`, never
the legacy whole-video command. `DetectionWindowCache` keeps at most three
30-second windows, queries with a four-second overlap for follow/trail
continuity, prefetches the next window and evicts distant windows after seeks.
Persisted rows and live job frames are deduplicated by `frameIdx`.
Both provider and AI window requests carry an active project/clip generation;
responses from a previous project or superseded tracking run are discarded.
Offline telestration export explicitly awaits each required detection window
before drawing, rather than treating the asynchronous playback prefetch as a
synchronous frame source.

Live AI events use the stricter `{projectId, videoId, jobId}` envelope.
`tracking-frame-batch`, progress, completion and error consumers reject any event
that does not exactly match their active scope. The frontend allocates `jobId`
and installs all three lifecycle listeners before invoking
`start_ai_tracking`, so even a very short clip cannot complete before the UI is
subscribed. Cancelling a native job keeps the single-runner queue slot occupied
until its final checkpoint batch is flushed and `JobCancelled` terminates the
Rust consumer; a replacement job therefore cannot overlap stale writes.
Runner errors are terminal for that attempt even when marked recoverable:
recoverable means the analyst may retry after correcting calibration or input,
not that the failed native job still owns the queue.

Each native job owns a bounded, ordered channel between inference and its
blocking database consumer. A full channel slows inference instead of dropping
frame batches, checkpoints, or the terminal acknowledgement. The first batch
atomically replaces the clip's previous AI rows, so an insert failure rolls the
clear back. Any later persistence failure cancels that run and suppresses its
progress and completion events. Post-processing divides a track at every gap
that interpolation intentionally leaves open, preventing a smoothing kernel
from pulling bounding boxes across a scene cut or long dropout.

The provider ball belongs to `provider_ball_positions`. An AI detection whose
class is `ball` remains in the selected video's pixel detection stream; it
must not populate `TrackingFrame.ball` without an explicit camera calibration
and fusion policy.

### Physical and tactical coordinate spaces

Native provider tracking, ball and event tables retain the real match pitch in
centre-origin metres. QC, speeds, distances, synchronization and
DataBallPy-compatible materialization consume those physical rows unchanged.

Pitch-facing frame reads use the recorded tracking pitch dimensions to project
players and the ball into `tactical_standard_105x68_v1`:

```text
tactical_x = physical_x × 105 / pitch_length_m
tactical_y = physical_y × 68 / pitch_width_m
```

The read prefers period tracking transforms and verifies that they agree on
one positive, finite match pitch size. If an F24/TRACAB dataset has no
tracking-domain transform row, it falls back to a consistent size from the
other recorded dataset transforms, which are derived from the same TRACAB
metadata. Missing, invalid or conflicting dimensions still fail validation.
The projection does not scale ball height and does not clamp out-of-bounds
coordinates. A player row at `(0, 0)` is a legal pitch-centre position and is
rendered by Pitch and its overlays. Native missing positions are represented
by absent player rows; Pitch Canvas does not use a numeric coordinate sentinel.
Pre-pipeline placeholder migration is outside this contract.

Provider replacement stages and validates a new dataset before atomically
switching the active dataset. It preserves every video-scoped AI row and
checkpoint. The previous dataset and source archive are marked superseded.

Import/load diagnostics keep units explicit:

- `provider_player_rows`: one row per player per frame;
- `dataset_frames`: every provider frame, and `provider_frames_with_players`:
  those with at least one player;
- `provider_ball_rows` and `provider_ball_coverage`: the frames with a ball,
  and their share of the dataset's frames;
- per-video `ai` / `ai-raw` row counts, logged separately and excluded from
  Pitch.

## Native provider import flow

The three native formats are compared stage by stage — recognition, identities,
clocks, coordinates, event mapping, synchronization and exported columns — in
[provider-data.md](./provider-data.md). This section and the ones below
hold the detail behind that comparison.

```
Provider selection
  → content probe and preflight
  → compressed byte-preserving source archive, written beside the next steps
  → lossless raw-event retention
  → canonical event normalization
  → batched tracking and ball staging, then a check that no frame repeats a player
  → versioned tracking QC and synchronization gate
  → event/frame synchronization
  → versioned tracking/event conversion
  → dataset-scoped CSV validation
  → archive finished, its path and source SHA-256 recorded
  → validation and atomic activation
  → project-root CSV publication
```

The manifest records original filenames, sizes, encodings, hashes, adapter
identity, parser version, and normalization ruleset. Canonical rows retain
source-event links and field provenance. Unknown provider types remain
queryable in the raw layer.

### Canonical event profiles

`databallpy-0.7.3` contains the upstream-compatible `pass`, `shot`,
`own_goal`, `dribble`, and `tackle` types. The default `databallpro` profile
preserves those meanings and adds `carry`, `reception`, `recovery`, and
`clearance`.

Compatibility behavior is pinned to DataBallPy `0.7.3`, source revision
`ba80f90a686c8e6359feb6fe709be73a3d013eda`. The Rust implementation uses that
revision's Opta mappings and synchronization workflow as its reference. The
profile name says what the five event types mean; it does not say which
alignment produced a link. That is each event's `sync_method`, described under
F24/TRACAB synchronization below.
The five-type export projection and F24/TRACAB sequence alignment are
implemented natively. Full Ajax–PSV acceptance requires all 1,139 compatible
events to be matched and mean confidence to remain within 0.02 of the external
DataBallPy golden. The application never invokes that Python package at runtime.

The DataBallPy alignment leaves `clearance` and `recovery` without a frame.
For F24/TRACAB imports a second step, `synchronize_f24_tracab_uncovered_events`
(`src-tauri/src/sync/`), links those two types from ball and player
trajectories and stores `sync_method = databallpro_v1`. It runs after the
DataBallPy alignment and writes only rows of those two types that hold no
frame, so the five compatible types stay row-for-row identical. An event whose
touch cannot be singled out keeps empty synchronization fields. Its
`sync_confidence` is an alignment score, not a probability, and is included in
the dataset's average. Measured against hand-labelled frames on two matches,
about 75–90% of clearances and 45% of recoveries land within 80 ms; see
`openspec/changes/archive/2026-12-25-add-trajectory-event-sync/methodology.md`. The alignment
core is database-free; `sync/store.rs` is its only database side, and
`sync/bench.rs` (ignored tests, `DBP_SYNC_BENCH`) measures it on local
projects.

Both alignment steps take the DuckDB connection to read a period (or a batch)
and to write their links, and release it while they align, so Pitch and
analysis reads are not queued behind a whole match of arithmetic. The
trajectory step watches the import's own cancellation flag — the one
`cancel_provider_import` sets — between events. A period whose alignment
exceeds its work budget is left unlinked and named in the import's warnings.

### Converted provider datasets

Native F24/F7 + TRACAB, Match XML + TGV and FIFA EFI imports automatically
materialize:

```
<project>/
├── tracking_data.csv
├── event_data.csv
├── provider_export_manifest.json
└── provider-data/<dataset_id>/exports/
    ├── tracking_data.csv
    ├── event_data.csv
    └── provider_export_manifest.json
```

The dataset-scoped files are generated first and are the recoverable converted
artifacts. The project-root files are managed publications for the active
dataset. They are staged under temporary names and replaced as a set; the
manifest is published last and records dataset ID, schema/profile versions,
row counts, sizes, and the ball-motion derivation method.

`tracking_data.csv` is a deterministic wide table with one row per provider
frame. Its leading fields follow the established DataBallPy workflow:
provider frame, ball, home/away player coordinates, period clocks, absolute
datetime, ball velocity/acceleration, synchronized event and confidence. It
appends the canonical frame id (the key `event_data.csv` links by in
`tracking_frame`), the two millisecond clocks and an explicit
`databallpro_event` projection. Ball derivatives use a bounded previous-frame
finite difference window and reset across periods or missing-ball frames.

Columns removed from the two files before release, so that nobody restores
them: `gametime_td` (the same value as `period_time_ms`), `dataset_id` and
`export_schema_version` (constant per file and already in the manifest, yet
12 % of a full-match tracking file), and from the event file
`original_event_id` (Opta's per-team counter, empty for Match XML),
`provenance_json` and `canonical_event_id`. The last was `event-<event_id>` on
every mapped row and empty exactly where `databallpro_event` is, so `event_id`
alone identifies a row — in the database as well, where the column no longer
exists; `databallpro_event_ids` in the tracking and Fused Data files lists
those `event_id`s (`12;13`). Provenance stays in `provider_events`;
the CSV import still reads `gametime_td` from files that have it.
`opponent_id`, `receiver_id` and `facets_json` are written only for a
Match XML + TGV or FIFA dataset, the adapters that fill them; the F24/TRACAB event
files of three full matches held no value in any of the three. None of this
renamed the format: it stays `databallpro-export-1` until public release (see
[provider-data.md](./provider-data.md#exported-files)).

Four meanings were settled at the same time, each checked against the source
files of three F24/TRACAB and five TGV matches:

- event `minutes`/`seconds` are the match clock, not the period clock;
- the event file has no `datetime` (it was the linked frame's time, not the
  event's own);
- a Match XML + TGV `datetime` carries no offset, because that feed's clock is
  local and nominal (see `export-system.md`);
- ball speed above 50 m/s, and the accelerations beside it, are empty.

`is_successful` for Match XML events now means what it means for F24: a shot
succeeds only by scoring, an own goal counts as scored, and a pass or cross
succeeds when the next event is a team-mate's reception within eight seconds
(the rule that already derived its receiver). `Blocked="True"` is a failure;
`Blocked="False"` decides nothing — a shot wide is not blocked either — and a
pass with no reception on record stays unknown. `Blocked` itself is kept in
`facets_json`.

That rule, and leaving TRACAB match officials off the roster, changed stored
values, so the rows they produce are stamped
`normalization_version = databallpro-2` (`PROVIDER_NORMALIZATION_VERSION`).
A dataset whose rows say `databallpro-1` was imported under the earlier rules
— `Blocked="False"` counted as success for every Match XML event type — and
needs re-importing to pick up the new ones. A change that can alter a stored
canonical value takes a new name, the same way a `sync_method` does; unlike the
export format, this is not waiting for public release, because the column is
what tells two imports of one match apart.

**One video offset per match.** Video time maps to tracking time through a
single offset and drift (`trackingStore`). That holds for TRACAB, whose frame
counter runs through half-time. It does not hold for a Match XML + TGV match
with video: the feed starts the second half exactly 60 minutes after the first
whatever the first half ran to, so an offset set in the first half is minutes
out in the second. No such match has video yet; per-period offsets are the fix
when one does.

Missing TRACAB source frames inside one period are materialized as explicit
gap-fill frames with no fabricated player or ball coordinates. The native frame
metadata records `is_gap_fill`; the wide CSV therefore remains contiguous while
its missing values remain empty, matching the DataBallPy reindexing behavior.
TGV stays at its validated native cadence and is never resampled. The adapter
measures matching epoch and period-clock deltas, accepting 100 ms (10 Hz) and
40 ms (25 Hz). A 10/25 FPS filename hint must agree with the measured clocks.
Real Match XML files declare `FieldLength` and `FieldWidth` in centimetres
(for example `10500 × 6800`), while TGV positions use absolute metres
(`0..105 × 0..68`) and Match events use centre-origin centimetres. The adapter
converts the pitch metadata to metres before centring tracking and ball
positions; treating the metadata as metres would inflate the canonical range by
100×. Provider timeline QC is period-aware, so the real half-time interval is
excluded from duration, gap and effective-player-cadence calculations.
After cadence, period transitions, and QC validate, Match XML events are linked
only to frames in the same period and within half of the measured cadence. Ties
choose the earlier frame deterministically. The stored method is
`tgv_period_clock_direct_100ms` or `tgv_period_clock_direct_40ms`; signed
offsets are frame time minus event time, and confidence is computed per event
as `1 - |offset_ms| / frame_interval_ms`. Events farther than half a frame from
the available period grid remain unmatched. This is a TGV-specific direct-clock
contract, not a DataBallPy row-level parity claim.

### Attacking-direction normalization

Every adapter normalizes to one frame, recorded on each row of
`provider_coordinate_transforms` as `orientation_policy =
"home_attacks_left_to_right"`: metres, origin at the pitch centre, **+x is the
home team's attacking direction for the whole match including extra time**.
Sources reach it by two different routes, because they state direction
differently.

**Opta F24 — per team, not per period.** F24 `x`/`y` are 0–100 percentages
already expressed in the attacking team's direction, so a change of ends is
already absorbed at the source. Home events are kept as provided and away
events are rotated 180° (both axes negated); there is no period flip, which is
why `f24-events-home` / `f24-events-away` carry `period_id = None`.

**Match XML and both tracking feeds — per period.** Match `LocationX/Y`, TRACAB
`.dat` and TGV positions are absolute pitch coordinates shared by both teams, so
each period is rotated 180° as a whole. Whether a period is flipped is
_inferred_, not assumed: `kickoff_direction_flip` reads the home team's mean x
at the start of the period, and only commits when it is at least
`MIN_KICKOFF_HALF_MARGIN_M` (5 m) from the halfway line — a frame closer than
that is not a kick-off shape and the scan moves to the next frame rather than
letting noise pick a direction. TRACAB and TGV share this rule, and a Match/TGV
import feeds the same flip map to its events and its tracking so the two cannot
diverge. A period the frames never settle falls back to
`assumed_period_direction_flip` (even periods are mirrored; period 0 is not a
playing period and is never mirrored). Every transform row records which of the
two decided it under `provenance_json.direction_inference`.

Own goals are the one event whose location does not follow from the rule above:
they are credited to the side that conceded, so in the normalized frame they
must sit at _that_ side's goal — negative x for home, positive x for away. An
own goal landing at the other end (by more than `OWN_GOAL_END_MARGIN_M`) is
mirrored back, which is a no-op on a feed that already reports them in the
conceding team's frame. The stored event's `provenance_json.own_goal_location`
records which branch ran. Both Opta own-goal spellings are accepted: the valueless flag qualifier
`28` and `280` with value `OWN_GOAL`.

Two QC checks guard the result, both reported through
`ProviderQualityReport.warnings`:

- **Tracking** — a period opening with the teams in their own halves must show
  the home side at negative x.
- **Events against tracking** — per period and side, the mean x of shots must
  point at the opponent's goal. This is the only thing tying F24
  events (oriented by team identity) to their TRACAB tracking (oriented by frame
  inference); nothing else forces the two to agree, and a mismatch degrades
  event/tracking synchronization silently rather than failing. A side is judged
  only with at least `MIN_ORIENTATION_SHOTS` (3) shots whose mean sits at least
  `ORIENTATION_SHOT_MARGIN_M` (5 m) off the halfway line.

Canonical CSVs are exempt: they arrive already normalized by DataBallPy,
carry no periods (`period_id = 0`) and no transform rows, and are stored as
provided.

**The pitch panel undoes it.** A frame of a rotated period carries the attribute
`source_rotated`, and `PitchCanvas` turns those frames back, so the teams keep the
ends they have in the video. Frames outside every period are stored unrotated, so
nothing jumps at half-time. `getInterpolatedFrame` turns neighbouring frames the
same way before it averages them. **Flip Pitch** turns the whole match, for a
camera on the other side. Only the drawing changes: marking, formations and
analyses read the stored positions, and exports leave the attribute out. A CSV
dataset has no transform rows and is drawn as provided.

Pitch frame reads join original provider team identifiers to
`provider_teams.side` and expose stable `Home`/`Away` labels to tactical
rendering. Physical provider rows and exported team identifiers remain
unchanged.

#### `side` is three-state, and stays that way

`PlayerPosition.side` is `'home' | 'away' | null`. `null` means the dataset
never attributed the player to a team — no `provider_teams` row for the team,
or an empty `side` column — and Rust deliberately does not guess
(`resolve_team_side` in `src-tauri/src/db/frames.rs` falls back only to a team
id that _is_ the exact word `home` or `away`).

Every consumer must handle all three states. Collapsing to a boolean —
`const isHome = player.side === 'home'` — files unattributed players with the
away team, which is not a cosmetic error:

- `collectTeamFrames` counted them into the away side's modal team size, so the
  detected away formation was computed from bodies that are not on that team;
- `detectAttackingTeam`'s ball-proximity vote handed possession to the away
  team whenever an unattributed player was nearest, and on a dataset where
  _nothing_ carries a side, every frame voted away and the whole marking
  overlay rendered against the wrong team;
- `PitchCanvas` drew them in the away blue and fed them to the away convex hull
  and the Voronoi tessellation.

The current contract:

| Consumer                                 | Treatment of `side === null`                                                                                                                                                                                            |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `collectTeamFrames` / `computeFormation` | excluded from both formations (`pl.side !== side`)                                                                                                                                                                      |
| `detectAttackingTeam`                    | excluded from the margin and the K-nearest vote; a frame with no sides at all resolves to `null` and falls through to the previous-frame chain                                                                          |
| `computeMarking`                         | neither defender nor attacker; never assigned or marked                                                                                                                                                                 |
| `PitchCanvas`                            | drawn in the neutral `UNATTRIBUTED_PLAYER_COLOR`, excluded from the convex hulls and from the Voronoi tessellation (pitch control partitions the pitch between _two_ teams; a cell belonging to neither has no meaning) |

`TeamSide` (no `null`) is the two-state type — `TeamFormation.side`,
`MarkingState.confirmedDefendingTeam`, `assignPlayersToLines`'s mirroring
argument — and comparing _those_ to `'home'` is fine.

The `no-side-boolean-collapse` ast-grep rule
(`.ast-grep/rules/tracking/no-side-boolean-collapse.yml`) fails the build on the
binding shapes that reintroduce the collapse.

#### An annotation's `team` is three-state too

`Annotation.team` (SQLite v24) is `'home' | 'away' | null` on the same terms:
`null` is an annotation of no team — a FIFA `KICK OFF`, or one of yours coded
without one — never a third team, and never filed with either side. Which club
a side is comes from the active dataset's team names (`teamNamesOf`,
`teamLabel`); without names the sides read Home and Away. Each consumer keeps
the third state:

| Consumer                                | Treatment of `team === null`                                  |
| --------------------------------------- | ------------------------------------------------------------- |
| Shared filter's team (`isOffered`)      | shows for either team                                         |
| Timeline colors (`teamColor`)           | keeps the tag's color while both teams show                   |
| Overlap detection (`overlapSource`)     | its coder's own source, apart from that coder's home and away |
| Analysis (`playerScopes`, `eventScope`) | counts toward both teams' time, never as an opponent's        |
| Descriptive statistics (`statSources`)  | no team choice for that annotation                            |
| Export (`Annotation_Team`)              | an empty entry                                                |

### Pitch player jersey labels

Pitch resolves jersey labels separately from the per-frame coordinate read.
`buildPitchJerseyLookup` in
`src/features/pitch/utils/playerJersey.ts` builds an identity lookup when
`providerAnalysis` changes, and `PitchCanvas` reuses it while rendering frames.
This keeps roster metadata out of the animation-loop payload and avoids adding
per-frame database or IPC work.

Native F24/F7 + TRACAB, Match XML + TGV and FIFA EFI datasets use the sanitized
`provider_players` metadata exposed by `active_provider_analysis_data`.
Resolution accepts either the stable provider team ID or its normalized
`Home`/`Away` side together with `playerId`. Native metadata is authoritative:
an explicit missing jersey stays unlabelled, even when the actor ID resembles a
canonical CSV label.

Historical canonical CSV has no native roster metadata, so it uses a deliberately
narrow compatibility rule:

- only exact `Home_<digits>` and `Away_<digits>` actor IDs are eligible;
- the actor prefix must match the frame player's team;
- only integer jersey values from `0` through `99` are displayed;
- opaque provider IDs and out-of-range suffixes are never inferred.

`PitchCanvas` caches one non-interactive `Konva.Text` child in each player group
and centers it inside the marker. All player markers use the same responsive
`7`–`10` px radius, whether labelled or not. Group opacity also applies to the
label, so interpolated ghost players fade as one visual unit. Replacing provider
analysis invalidates the paused-frame render guard and redraws the existing
nodes, which keeps labels correct even when playback is stopped.

Resolver coverage lives in
`src/features/pitch/utils/playerJersey.test.ts`; the imperative rendering
contract is guarded by
`src/features/pitch/components/PitchCanvas.coordinate-contract.test.ts`.

F24/TRACAB uses `databallpy_nw_stable_v1`. Each period first aligns
its first pass/shot to the first live frame with the upstream one-second seed.
Live/dead intervals determine bounded batches. Similarity combines time,
event-to-ball distance, actor-to-ball distance, ball acceleration,
actor/ball-separation trend, and shot direction as applicable; the
Needleman–Wunsch recurrence uses upstream event/frame gap scores and preserves
event order. Confidence is the selected frame/event similarity, not an
adapter-wide constant. Rust finite differences replace pandas/Savitzky–Golay at
runtime, so the licensed acceptance uses count/coverage and aggregate-confidence
tolerances while retaining exact source/frame diagnostics for later refinement.

The method name stands for recurrence, similarity and batching together, and
changes whenever a link could move:

| `sync_method`                       | Meaning                                                                                                                                                                                                              |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `databallpy_nw_stable_v1`           | Current. Scores are f64 with the per-frame gap removed (`h = f − frame × gap`), the recurrence of DataBallPy `36907e31e8e5fbb460c7033255ba152935a9a776`. Upstream's optional frame-window pruning is not ported.     |
| `databallpy_0_7_3_needleman_wunsch` | Datasets imported earlier. Same similarity and batching, f32 scores with the gap added per frame; the rounding grew with batch length and could outweigh a small similarity difference between two candidate frames. |

On the two hand-labelled matches the two methods differ on 5 of 1,628 events,
by one or two frames, none of them a pass or shot. With a whole period as one
batch — what missing live/dead flags produce — they differ on about 3.7%, by
up to 440 ms. Existing datasets are not recomputed; a re-import applies the
current method. The scripts that replay both kernels on a project are in
`openspec/changes/update-provider-import-upstream-fixes/reference/`.

The native links are not DataBallPy's event for event. On Ajax–PSV, paired by
event id with DataBallPy 0.7.3's own processed output, 70% of the 1,139 links are on
the same frame, 93% within 80 ms and 99% within one second. The recurrence is
not what differs: given the same similarity matrices it returns upstream's
frames. The difference arises before it — similarity inputs, batch membership,
or upstream's frame-window pruning — and has not been attributed further.

`event_data.csv` contains one row per raw provider event. Canonical fields are
left-joined, so unsupported source events stay present with null canonical
values and their full raw payload. `databallpy_event` is populated only for the
pinned five-type vocabulary; `databallpro_event` also exposes carry,
reception, recovery, and clearance.

For native provider datasets, the manual Data Export dialog exposes Event Data
in both CSV and JSON alongside its other tables. The dialog gates Event Data on
the dataset actually carrying raw events (`load_data_export_rows`), so a CSV
import without inline events is not offered it. Standalone provider
tracking remains automatically materialized as `tracking_data.csv` instead of
appearing as a manual format of its own. Both provider serializers consume the same
projection: CSV nulls are empty cells, while JSON nulls and numbers retain
their native types and facets/provenance/raw payloads remain JSON objects.

### Absolute timestamps

Tracking sources state time in two ways: a wall clock (TRACAB frame counters,
TGV epochs, a CSV `datetime` column) and a match-relative offset. The adapters
store the relative value in `timestamp_ms` and, when the source has one, the
wall clock in `provider_frame_metadata.absolute_timestamp_ms`.

Exports read the wall clock from that column, falling back to the relative
timestamp for a source that has none. `projects.tracking_epoch` is a retired
column from the removed pre-pipeline importer and is no longer read.

Only an instant is stored there. A CSV `datetime` written without a UTC offset
is a local clock — it is what a Match XML + TGV export writes — so the CSV
adapter uses it to order and space the frames and leaves
`absolute_timestamp_ms` empty (`csv_clock_is_local`). Without that, a TGV
match exported to CSV and imported again would come back as a CSV dataset
whose local kick-off time reads as UTC. Whether a dataset's stored wall clock
is UTC is decided from its `ProviderBundleKind` in
`provider_export::has_utc_wall_clock`, by an exhaustive match: a new adapter
has to answer the question before it compiles.

### Import replacement

Every source, CSV included, is staged as a new provider dataset and swapped in
atomically by `activate_provider_dataset`. Re-importing a match therefore
supersedes the previous dataset rather than mutating it, and the superseded
dataset's rows are released in the same transaction. The `provider_datasets`
row, its archived source bytes and its diagnostics survive as the import record;
the CSVs derived from it (`provider-data/<dataset_id>/exports/`) are deleted once
the new dataset is active, since nothing reads them and the project-root files
belong to the new dataset. When the re-imported source files match an existing
archive's file names, sizes and SHA-256 digests, that archive is reused rather
than zipped again (the files are hashed for this only when a stored manifest
already lists their names and sizes), duplicate `sources.zip` copies for the
same source set are collapsed to one surviving file (updating `archive_path` on
all matching records and pruning empty replaced folders), and abandoned
`staging` rows and orphaned UUID folders from interrupted sessions are
discarded. Only archives inside the project's own `provider-data/` are reused or
deduplicated: rows written before `archive_path` was stored project-relative
hold absolute paths, which in a copied project still name the original folder.
An unregistered UUID folder whose `sources.zip` still reads back is kept, since
with its row lost it may be the only copy of that import.

### Importing and replacing provider data from Pitch

Pitch uses one preflight-and-review flow for the empty-state import button and
drag-and-drop. The picker takes `csv`, `xml`, `dat`, `txt`, `json` and `zip`
files, and all files of the match have to be selected at once.
`preflight_provider_bundle` recognises them, parses display metadata and
returns teams, cadence, file summaries, automatic identity-match count, and
unresolved identity candidates. No dataset rows are written during preflight.
CSV preflight reads the header plus at most 100 clock samples; it does not
materialize the match. The canonical CSV adapter selects one clock by a fixed
priority shared with the importer: `datetime`, `timestamp_ms`,
`period_time_ms`, `timestamp`, `time`, then `gametime_td`. The `_ms` columns
are milliseconds, `timestamp`/`time` are seconds, and pandas timedeltas use
their clock representation. The confirmed import streams rows in bounded
batches and rejects non-finite clocks or coordinates before activation.

Provider files can also be dropped on Pitch:

- with no provider frames loaded, this starts the import;
- with provider frames loaded, it asks before the importer is called.

The confirmation shows the detected format, teams, cadence, and files, reports
the current provider-frame count, and makes the source boundary explicit:
provider data is replaced while video AI tracking and telestration effects are
preserved. Unsupported, incomplete, or identity/cadence-mismatched files are
rejected without changing data.

For F7/TRACAB, provider IDs that uniquely agree are accepted
automatically. Jersey, exact-name, and fuzzy-name matches remain proposals.
The preflight groups every proposal by F7 player and requires the user to choose
a TRACAB actor or explicitly leave that player unmatched. The chosen links,
rejected alternatives, confidence, method, evidence, and confirmation flag are
stored in `provider_identity_links`; accepted links then place canonical events
in the same player and team identity space as tracking. Raw event identities are
never rewritten.

The confirmed review calls `import_provider_bundle` with the complete path list
and explicit `ProviderIdentityResolution` values. Match/TGV has no cross-source
identity-choice step: Match metadata supplies roster identity while its TGV
tracking supplies positions. The TGV cadence probe reads consecutive epoch and
period-clock deltas, accepts only 100 ms or 40 ms, and rejects a filename
10/25 FPS hint that conflicts with measured clocks.

The import overlay exposes a cancel action after the importer emits its staged
`dataset_id`. Cancellation is checked between parse/normalize stages, for every
tracking batch and while the sources are archived. Immediately before activation the importer
atomically closes the cancellation window; a request accepted before that
point discards only the staged provider rows and this attempt's archive. The
previous active provider dataset, project video, and every AI row/checkpoint
remain visible and unchanged.

### Native provider quality gate

After tracking is staged and before event/frame synchronization, native formats
receive a versioned `databallpy-0.7.3-qc-v1` report. It records live-frame ball
missing percentage and longest gap, invalid ball-speed percentage and run,
players exceeding 12 m/s for more than 0.5% of observed transitions, internal
player gaps, live-frame home/away/ball coverage, and the period-start
kickoff-position check.

The warning thresholds follow pinned DataBallPy behavior: missing ball >1% or
at least one second, ball speed missing/invalid or >=50 m/s for >1%, and player
speed >=12 m/s for >0.5%. Only the upstream hard gate disables default
synchronization: more than 30 seconds of live frames with fewer than seven home
players, fewer than seven away players, or no usable ball position. A failed
gate does not reject tracking; the dataset is activated with unsynchronized
events and the exact report is retained in `provider_quality_reports` and the
activation diagnostics.

During validation/import, an overlay blocks Pitch editing but leaves the current
Pitch visible. The tracking store keeps this status active through the
provider-frame reload, so the overlay only clears once Pitch is rendering the
new dataset. Existing sync offset and drift values are retained because a
replacement may share the same timeline; the confirmation reminds the user to
review sync when the new CSV uses a different timeline.

After a successful native import, the Data Quality dialog also shows the
persisted provider diagnostics: raw and canonical event counts, counts by the
canonical type, synchronized-event coverage, ball frames, DataBallPy QC
gate status, unmapped provider labels, and warnings. These values come from
the activated dataset rather than being recomputed from the published CSV.

## Storage: DuckDB

Native imports use `provider_datasets`, `provider_teams`, `provider_players`,
`provider_periods`, `provider_roster_entries`, `provider_identity_links`,
`provider_coordinate_transforms`, `provider_frame_metadata`,
`provider_tracking_frames`, `provider_ball_positions`, `provider_raw_events`,
and `provider_events`.

The structural tables preserve information needed before synchronization:

- `provider_periods` stores provider and canonical frame/time boundaries;
- `provider_roster_entries` stores source actor identity, lineup status,
  position, jersey and active intervals;
- `provider_identity_links` records cross-provider matching method, confidence,
  evidence and user confirmation without silently resolving ambiguities;
- `provider_coordinate_transforms` stores period/domain-specific forward and
  inverse transforms, pitch dimensions, units and orientation policy. Pitch
  validates that tracking transforms agree on the match dimensions before
  deriving its 105 × 68 tactical projection.

All four are keyed by `project_id` and `dataset_id`, written transactionally
while the dataset is staged, and removed only with that staged dataset.

`provider_tracking_frames` has no primary key. It holds a row per player per
frame, 3 to 7 million for a match, and an index of them took more than half the
time of a replacement and most of the file. What the key guaranteed is checked instead:
`assert_unique_player_rows` refuses a dataset that lists a player twice in one
frame, once after the tracking is staged and again at activation. Keep the
keys of the other provider tables; they are small.

The two event tables are keyed differently on purpose. `provider_raw_events`
is keyed by `source_event_id`, the provider's own id, and `provider_events` by
`event_id`, an integer that is the event's one identity inside the application:
the raw event's `ordinal` for a native format, the file's own event number for
a CSV. The synchronization steps, the exports and the analysis payload all
address an event by it. A CSV that gives two events one number keeps it on the
first and numbers the rest after the highest (`canonical_csv::parse_events`),
so the key holds for every source. There is no separate "canonical" id: the
`event-<n>` text that used to play that part was removed, and a project file
that still has it is rekeyed when it is opened (see
[data-persistence.md](./data-persistence.md#duckdb-schema-changes)).
Datasets have staged, active, or superseded status. Pitch reads, formation/team
centre caches, physical metrics, team distance, QC, gap detection, provider
synchronization, and export resolve the active dataset and query provider
tables directly. Activation removes an obsolete pre-pipeline projection
instead of duplicating the match into `tracking_frames`; video AI rows and
checkpoints in that table are preserved. Analysis (physical metrics, team distance and QC) requires an active provider
dataset; projects without one return empty results and require re-import.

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

`detectDataGaps(projectId)` identifies intervals where tracking data is missing.
Native adapters keep their frame sequence dense with empty `is_gap_fill`
frames, so detection compares the surrounding real observations rather than
treating a gap-fill row as a measurement. Period transitions are excluded.
`GapLayer` converts the resulting data-clock interval back to video time using
`video = (data - syncOffset) / driftRate`; minor gaps are yellow and macro gaps
are red.

## Tactical Overlays

The 2D Pitch Panel supports dynamic visual overlays computed directly from player coordinates in the animation loop:

### 1. Convex Hull

- **Algorithm:** Andrew's Monotone Chain algorithm ($O(N \log N)$) implemented in `src/features/pitch/utils/convexHull.ts`. The upper hull iterates the sorted points backward in place (no array copy).
- **Exclusion:** Goalkeepers are excluded from the hull computation.
- **Visuals:** Shaded semi-transparent team polygon (`rgba(..., 0.15)`), dynamic area calculation text centered at the top, and dynamic team dimensions (length and width) bounding the team's extent.
- **Per-frame cost:** all hull/area work is **skipped entirely when the overlay is off** (`showConvexHull`), and each team's hull is computed **at most once per frame**. Because convex-hull membership is invariant under the data→pixel affine transform, `PitchCanvas` hulls in data space (for the shoelace area in m²) and projects those same vertices to pixels for the rendered polygon — instead of running the hull a second time. See `computePolygonArea` and the `toCanvasCoords` reuse in `PitchCanvas.tsx`.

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

Detects each team's tactical formation (e.g. `4-3-3`, `4-2-3-1`, `3-2-5`) with possession-phase separation (`IP` vs `OOP`) and draws formation lines that connect the **live** players, deforming with play. Goalkeepers and unattributed (`side === null`) players are excluded.

**Files:** algorithm in `src/features/pitch/utils/formation.ts`; store wiring in `src/shared/stores/trackingStore.ts`; settings popover in `src/features/pitch/components/PitchPanel.tsx`; rendering + recompute trigger in `src/features/pitch/components/PitchCanvas.tsx`.

#### Pipeline

Detection runs over a windowed slice of frames (see _Sliding window & possession phases_ below) and produces, per team, a label, per-line player counts, a resolved possession phase, a confidence, and a set of **role anchors**:

1. **Normalize direction & filter phase** — dead-ball frames (`isFrameDead`) are excluded first. When `formationPhaseMode` is `'auto'`, `'in_possession'`, or `'out_of_possession'`, frames are annotated with `detectAttackingTeam` and filtered per team (`'auto'` resolves the active attacking team around the playhead via majority vote, pairing the attacking side's `IP` shape with the defending side's `OOP` shape; datasets without ball/possession attributes fall back cleanly to `'all'`). `detectAttackingTeam` trusts the provider's possession value first (`home`/`away`, TRACAB's `H`/`A`, or `0`/`1`) and only guesses from the players nearest the ball when there is none. Each team is rotated so it attacks `+x` (away mirrored `x → -x, y → -y`).
2. **Scale-normalized Role EM (Bialkowski et al., 2014; Shaw & Glickman, 2019)** — on each frame the `k` outfield players are centered on their centroid and normalized by longitudinal/lateral spread $(\sigma_x, \sigma_y)$ so compact low blocks and stretched presses align in a common dimensionless space. Templates are seeded from the medoid-spread frame and refined via Hungarian assignment (`solveAssignment`, $O(k^3)$) + anisotropic diagonal-covariance EM.
3. **2D canonical template matching (Bauer et al., 2023)** — for 9–10 outfield players, the learned 2D role anchors are standardized and matched against `FORMATION_TEMPLATES` (20 symmetric canonical shapes spanning back-4, back-3/5, diamond, low-block, and modern `3-2-5` / `3-2-4-1` / `2-3-5` build-up structures, including every formation in the built-in Tactical Phases layout) via the 2-Wasserstein distance (`matchFormationTemplates`). Each role inherits its line assignment directly from the best 2D template; 9-man red-card shapes pad one zero-cost dummy row to derive exact reduced labels (e.g. `4-4-1`). Non-standard sizes (`k < 9`) fall back to 1-D CKmeans (`detectLines` + `adjustAsymmetricFullbacks`). Confidence blends template fit, within-role stability, and runner-up margin, and is scaled down when less than 3 s of play contributed. The 0.85 distance limit is deliberately loose: on real matches a tighter one rejected real shapes, and the 1-D labels that replaced them were no better.
4. **Temporal hysteresis** — `FormationStabilizerState` tracks confirmed labels per `${side}:${phase}` so `IP` and `OOP` maintain independent stability without delaying turnovers. Marginal boundary challengers must lead for 1.5 s of data time (two recomputes during playback; recomputing at one playhead position never changes the label), whereas decisive structural shifts ($\Delta W_2 \ge 0.085$) and timeline seeks ($|\Delta t| > 8\text{ s}$) switch immediately.

#### Live, per-frame lines & role anchors

The detected shape is a window average, while the drawn lines track players in real time. Each animation frame, `assignPlayersToLines(anchors, players, side)` matches the current outfield players to the learned role slots in scale-normalized 2D space and returns a **line index per player**. Multi-player lines draw a dashed polyline ordered across pitch width. Enabling `showFormationAnchors` in the Formation settings popover additionally renders translucent rings at the window-averaged 2D role positions.

#### Sliding window, possession phases & offline MP4 export

- `recomputeFormation(videoTime?)` windows frames around the active time (`formationWindowSec` presets: `10` / `20` / `30` / `60` s, default `20` → ±10 s), expanding within the resident window when an `IP`/`OOP` phase slice holds less than 3 s of play, whatever the frame rate. It clears the result when the window at the playhead has not loaded or no frames surround it, so a seek never shows, or makes the incumbent of, a shape from elsewhere in the match.
- Live playback triggers an async `setTimeout(…, 0)` recompute when the playhead moves more than ~2 s, and `PitchCanvas`'s paused fast-path guard watches `formationResult` + `showFormationAnchors` so paused seeks and popover edits repaint immediately.
- Offline MP4 animation export (`overrideTime !== undefined`) detects synchronously every 2 s of exported clip time through `createExportFormation`. Each export has its own result, hysteresis and throttle and calls the store's `detectFormationAt`, which does not change `formationResult`. A live recompute during an export therefore cannot alter the clip, and exporting the same clip twice gives the same labels. `restoreLiveFrame` ends the export.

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
- The formation label sits in the margin above each team's own half; the side is `(team.side === 'home') !== isFlipped`, so labels swap when the pitch is flipped.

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

## The project filter in the analysis dialogs

**Settings & Tools** in the title bar opens Descriptive Statistics, Event
Explorer, Physical Metrics and Player Heatmap. All four read the timeline's
filter and none has a team, category or label choice of its own. `ScopeBar`
shows its conditions in one row below the title. Team and time always apply.
Annotation and qualifier conditions get a dashed outline while they do not
limit the result, that is, until **Matching annotations only** is ticked
(`useAnnotated` in `useScope.ts`, one state per dialog). The box is there only when the filter holds
such a condition, and it is disabled, with the reason, when the video cannot be
mapped to the data.

`useDataClock` gives the conversion from a video frame to tracking seconds,
`presentationTimeOfFrame(index, frame) * driftRate + syncOffset`, and the
period starts. `playerRanges` in `playerScopes.ts` turns a scope into the time
that counts for one player: `null` for the entire match, an empty list for
nothing, never one for the other. It takes the annotations of the player's own
team and those without a team, and merges overlaps, so a player in two
simultaneous phases contributes each sample only once. A home phase never
limits the away team. A team that the filter leaves out has no time.

The data has whole milliseconds, but the period starts arrive in seconds. Round when you
convert or subtract them: `(3825.64 + 900) * 1000` is a little less than 4725640, and
`3825.64 + 300 - 3825.64` a little less than 300. Without it, the speed zones lost the last
ten seconds of a quarter hour, and `matchClock` showed 49:59 for 50:00.

### Comparing players' scopes

Timeline, Matrix counts and the analysis dialogs share the project time
selection. Counts use the annotation start. Events use their own timestamps.
For the two player views, `playerScopes.ts` applies non-time filters first,
then clips completed spans to the requested half-open interval. A clip from
14:58 to 15:08 contributes 2 s and 8 s to consecutive quarter hours.
The total uses the union, even if several phase rows contain the same action.
An empty selection contributes no exposure. A new player keeps the range and the
CSV confirmation. A new dataset or project clears both. Clearing the filter's
last row or qualifier returns to the whole match with a notice, and choosing
another does not narrow the range by itself.

Both player views compare through `usePlayerComparison`, whose state the dialog
holds and drops with the dataset or itself. `PlayerBar` shows the project's filter
for a single player, and in its place everything that is compared:

- **Compare periods** sets one player in two periods, **Compare players** two
  players in one. A `Period` is a time, the annotations of one code, or both.
- A comparison never writes into the project's filter. It begins with it
  (`livePeriod`, `usualPeriods`): the halves, or the filter's own time or
  annotations beside the full match. `only: 'filter'` stands for annotations that
  one code cannot say. The filter's team does not count, as each side names its
  player; the video crop limits both sides.
- The two sides are never the same (`replaced`): choosing what the other side has
  makes them change places.
- The state keeps conditions, not results, so edits and sync changes recompute
  both sides. What was not chosen yet follows the filter.

One player's two sides are one `analyzePlayer` request, two players' are one each,
compared only when both answers carry the same `datasetId`. A query goes by player
ID alone, so an ID that two teams share cannot be compared. The difference is the
second minus the first of the unrounded values, and only where both were measured.
The pass comparison in the Event Explorer keeps its own A and B (`useComparison`).

The heatmap and the areas both show the attack towards the right
(`attackingRight` in `heatmapCanvas.ts` turns an away player's positions by
180°),
also in the exported picture. Without a known direction the positions stay as
they are and no arrow is drawn. Speeds are stored in m/s and shown in km/h, like
the zones.

`db/metrics.rs` computes consecutive raw displacements before clipping.
A valid step needs two unfilled adjacent frames in one period, a positive
interval up to 500 ms and speed at most 44.72 km/h (12.42 m/s), the fastest a
human has run. Native formats count periods
above 0 only, so movement at half-time and before kick-off is left out. A
canonical CSV keeps its single period 0 or 1. Prorate distance by overlap
and use the original speed zone. Average speed is distance divided by valid
time. Maximum speed is the highest one held for half a second: suppliers correct
positions by some decimetres in a single frame, which reads as 40 km/h and more.
Against the speeds in four TRACAB files, single steps gave a maximum 6.1 km/h too
high on average, half a second is off by 0.3. `compute_team_distance_timeline` splits steps at minute boundaries and
counts the minutes of every period from its own first frame, so a team that is
tracked later still lines up. `teamDistances.ts` puts the periods one after the
other and gives the home team's lead up to every minute and in every five.

`db/passages.rs` slides windows of 1, 3, 5 and 10 minutes over the same valid
steps, starting at every sample, for total distance and for distance above
5.556 m/s. Fixed minutes would read 4 to 15% too low on average. A window lies
between a player's first and last step of one period and of the chosen time, with
at least 95% of it tracked: demanding all of it lost up to 17% of a peak to one
missing frame. Rates divide by the window, not by the tracked time. Of equal
windows the latest counts, since the review then opens with the running itself.
The windows slide in Rust because the SQL form took over 3 s a match, against
about 0.5 s. The view queries one range only, so annotations cannot limit it.

`db/zones.rs` gives one player's metres by speed zone in every ten seconds of each
period, splitting steps at the marks, so all parts together equal the player's bar.
`speedZones.ts` adds them up to the five minutes around every ten seconds. Near the
edge of a period or of the player's time the nearest full five minutes count, so that
the areas reach half-time. Shorter windows scaled up gave 11 of 31 players in one match
a peak at an edge that was higher than any real five minutes, by up to 45% above
20 km/h. Fixed five minutes would cut the peak of running above 20 km/h by about
15% on average, and by up to 41% for one player. The rules for lost time are those of
the passages. The zone limits are `ZONE_LIMITS` in `db/metrics.rs`, for both the bars
and the areas. The axis of the shares has fixed ticks, since rounding makes their sum
a little more than 100.

`analyze_player` returns aggregates, review intervals and either action
details or a 210 × 136 grid. Spatial comparison projects the clipped
midpoint before assigning time to the five channels at y = ±9.16 and
±20.16 m. Rotate away positions by 180 degrees. Exclude out-of-pitch
midpoints from the denominator. `regions` holds the chosen channels and
rectangles: `regionSeconds` and the clips are of their union, and
`eachRegionSeconds` is of each. Until the user chooses, `SpatialMaps` takes the
channel that holds most of the returned grid, in a comparison that of the first
side. Two players share an area only when both sides are known, since each has to
attack to the right. The region share uses raw time. Display smoothing corrects
truncated kernels before convolution.

ACC/DEC v1.1 and COD v1.1 use a period-aligned 10 Hz grid. Each period requires
at least 10 Hz nominal cadence and a median interval within 10% of nominal.
Additional breaks occur above 1.5 nominal intervals. For ACC/DEC only,
smooth raw XY positions before resampling. Use normalized Gaussian weights
with σ = 60 ms on actual time offsets within ±240 ms. Reflect the sequence
about the half-step outside each run, repeating the endpoint. At 25 Hz this
gives a radius of six samples. COD uses the original unsmoothed grid.
The same input timestamps determine coverage for both paths. Differentiate a centred
three-speed mean over 200 ms. ACC and DEC count signed excursions beyond
±3 m/s² for at least 500 ms between interpolated crossings. COD candidates
start with the first, middle and last five-position means in a 25-point
window. Both stages require entry ≥3 m/s, exit ≥2 m/s and turn >45°.
Select local angle maxima, then refine within ±200 ms among complete
window centres in the same run. Fit XY against time by least squares over
each adjacent second (11 points including the shared centre). Recheck
both slope magnitudes and their unsigned angle. Keep the largest passing
angle, earliest on ties, dropping failed candidates. Suppress peaks less
than 1 s apart before and after refinement, preferring larger angles then
earlier times. Scope and review use the final peak. Recomputing historical
matches can increase counts compared with the previous 3/3 m/s gates. The displayed
detection time counts eligible grid centres. Without any, the count is a dash
with its reason: no valid time, `rejectedSeconds` (valid time in periods whose
cadence rules detection out), else no complete window. Position noise can change counts markedly. Validate against
independent reference signals before comparing providers.

## Descriptive Statistics

The analysis read includes timed canonical events even when they have no
position. The Event Explorer's map skips those rows. Descriptive Statistics uses
their type, subtype, outcome and player identities when available. It keeps
this event data separate from the timeline's annotations: the user's own and
the imported FIFA phases, events and players. Each source supplies its own dimensions from
populated fields. Multiple values in one qualifier group form a single
combination so that one record contributes only once to a sunburst level.

`statSources.ts` builds one set of rows per source. `SOURCE_GROUPS` lists them
under two headings, the timeline's annotations (`annotations`, `phase`,
`event`, `player`) and the provider's data (`match`); the dialog shows a heading
only when the project has one of its sources. The dialog filters the
selected source by team and uses the project time selection.
The media clock for events is `(timestamp - syncOffset) / driftRate`.
Annotations already refer to video frames. The analysis query returns
`periodStarts` as ordered pairs of period ID and first observed tracking
time in seconds for periods 1–5. Events carry their own period ID. For an
annotation the dialog finds the latest period start at or before its
converted start time. The last 15-minute bucket of each half includes
stoppage time. Without verified first and second period starts the dialog keeps a
continuous clock and hides half-time presets.

Sankey transitions use consecutive records within each team, period and
coder. The gap runs from the preceding end to the next start. Overlapping
or simultaneous records do not form a link. The share of a link uses all
outgoing transitions at its origin, including those outside the displayed
top results. The list beside the chart groups all links by origin; only the
chart is limited to the most common ones.

### Video review and timeline jumps

`buildSunburstData` retains each record at every node on its selected path.
`transitions` retains one interval per occurrence, from the preceding
action's start to the next action's end. Both charts pass those moments to
`StatsReview`. The preview adds three seconds of context at point endpoints
and clips the range to the video. Continuous playback skips unavailable
ranges and stops after the last clip.

Starting a preview pauses the main player. Changing the selection stops the
old preview. **Go to timeline** ends the matrix playlist, requests a pause
and seeks to the selected moment's original start frame. For timed events,
`frameOfTime` resolves the unpadded media time using the frame index or the
video rate while the index loads. The dialog closes after requesting the
seek. See [Qualifier matrix window](./code-window.md#qualifier-matrix-window)
for the separate playlist that drives the main player.

## Event Explorer

The **Event Explorer** (`EventDistributionDialog`, once named Event
Distribution) has two pages that keep their state while it is open: all primary
events (`pass`, `shot`, `dribble`, `tackle`) on a schematic pitch
(`EventOverview`) and `PassWorkspace`. The type counts are also the switches of
the map and the list. An event of any type can be reviewed; `eventMoment` gives
its place in the video. Both use the project's timeline filter
(`useTimelineFilter(projectId, true, true)`): the filter's team is the team of
the events, and its codes and qualifiers matter only while **Matching
annotations only** is ticked.

### Scope: `eventScope.ts`

`eventScope(conditions, annotations, clock)` decides which events pass. The
relation says whose annotations count for an event: those of its own team (and
those without a team), those of its opponent (only annotations with a team), or
anyone's. An event of no team meets only annotations without a team, and never
an opponent's. Intervals are half-open. Points and unfinished clips cover no
time and are counted as left out. `anyTeam` keeps the opponent's rows in the
filter panel and in the scope. The Timeline itself still hides them, so a
filter naming only the opponent's rows shows nothing there.

`seconds` is the playing time covered, for both teams that of either. It is cut
to `periodStarts` and `periodEnds`, so half-time never counts, and is `null`
without them.

### Passes: `passes.ts`

`passesOf` turns every pass to attack right when `homeAttacksRight` is set; an
away pass is rotated by 180°. Zones are given for that direction on the
105 × 68 pitch: thirds at x = ±17.5, channels at y = ±9.16 and ±20.16, penalty
areas from |x| = 36. Each point lies in one third and one channel. A point up
to 1 m beyond a line counts as on it, because feeds put throw-ins and balls
played out there; one further out has no usable position. Lengths and gains use
`displacement`, in real metres, never the projected points.

A route is a start place and an end place, each inside or outside an area, or
anywhere. A pass without that point fails any place but anywhere, so the
workspace says how many passes have no end, by result.

`passOutcomes` says what a dataset records:

| Value      | Formats            | Shown                                              |
| ---------- | ------------------ | -------------------------------------------------- |
| `recorded` | Opta F24, FIFA     | completed, failed, unknown and the completion rate |
| `received` | Match XML with TGV | received, failed (blocked) and unknown; no rate    |
| `missing`  | CSV                | unknown only                                       |

A TGV reception proves a pass arrived, but most lost passes stay unknown: a
rate over the known ones would read 95% and more. F24 stores an offside pass
as type 2 with a successful outcome. The explorer counts it as failed; the
stored outcome, Descriptive Statistics and the exports keep the provider's
value. A CSV's direction of attack is unconfirmed (`homeAttacksRight` is
false), so its passes keep the field's direction and only drawn areas apply.

Choosing a result narrows the maps, the list and the review, never the counts
or the rate. **Compare** freezes the conditions as A; annotations, clock, passer and
areas are shared, so both sides follow edits and sync changes. Differences are
B − A, in percentage points for the rate, and a dash if either side has no
value. Another project or dataset, or closing the dialog, starts anew.

`StatsReview` takes `selected` and `onSelect` from the pass list. `bounds` keep
the three seconds of context inside the pass's own period.

### Where the events come from

For an active native provider
dataset, the dialog reads coordinate-bearing rows from `provider_events`,
projects their physical coordinates into the same 105 × 68 tactical space as
Pitch, and resolves team/player labels from `provider_teams` and
`provider_players`. Synchronized frame timestamps are preferred; a validated
period-clock timestamp keeps unsynchronized but spatially valid events
available when QC has gated synchronization.

CSV has no separate raw event feed. When a row contains `databallpy_event` or
`databallpro_event`, the adapter creates one raw row per distinct source event
and links every supported type to a canonical event on that row's renumbered
frame. Unknown event types remain in Event Data and diagnostics instead of
being discarded. Missing `event_id` and `sync_certainty` values receive a
stable import ordinal and direct-sync confidence; their raw payload retains the
original row attributes. The event team comes from explicit
`team_possession`/legacy `ball_possession` and records that derivation in
provenance. CSVs without inline event columns continue to expose no
Event Explorer or Event Data rows; the importer never invents events from ball
position.

## Frontend Store: `useTrackingStore`

See [State Management](./state-management.md#usetrackingstore) for its fields.

Key initialization flow on project open:

1. `resetTracking()` — Clear previous data
2. `initFromProject(project)` — Set sync offset and drift rate from project metadata
3. `loadTrackingData()` — Load the dataset extent, roster, goalkeepers and the
   first tracking window from DuckDB, and detect gaps

### Analysis result ownership

Physical-metric dialog requests discard results after their effect is cleaned
up, including errors and loading-state updates. A failed team timeline is shown
as an error rather than retaining an earlier curve. Metrics and heatmaps preserve
nullable provider sides: unknown players remain neutral and do not contribute
to home/away curves or receive a guessed direction arrow.

Reliability CSV parsing preserves quoted LF/CRLF fields. Cohen, bootstrap and
Fleiss compare canonical sets of the export's semicolon-separated simultaneous
labels (trimmed, unique and sorted), with empty background distinct from a
literal label named “No Annotation”. These and the present/absent indices
(event κ, PABAK, Prevalence, Bias) compare the same frames (`comparedFrames` in
`kappa.ts`); IoU is unaffected by blank frames. A frame that every rater left
blank in the selected column is background and counts as agreement, except
while the ball is dead: dead ball is never annotated, so those frames are left
out. A frame anyone annotated always counts, dead ball or not. With nothing
annotated, κ is undefined and the dialog says so instead of showing a number.

Whether the ball is dead comes from the CSVs' `ball_status` column (see
`export-system.md`). It describes the match, so any one file can supply it. A
frame is dead when some file says so and none says alive, and an unknown status
never removes a frame. In Fused Data, which has the provider's own value,
period 0 is dead too when the source numbers its periods: TRACAB flags some
half-time frames alive. The dialog says how many frames were left out. It warns
when no file has a status, because dead-ball blanks then stay in and can raise
κ, and when the files disagree, which usually means different sync settings.
`tools/annotation-compare.html` has its own copy of these rules; a parity test
keeps its κ equal to the dialog's. The CSV format reserves semicolons as
label separators, so annotation and Code Window tag text may not contain one
(see `export-system.md`). Files are aligned on `Frame`; a set mixing Fused Data
(tracking frames) with Frame-by-frame Annotations (video frames) is refused rather than
compared. Changing rater inputs invalidates both displayed results and
in-flight calculations.
