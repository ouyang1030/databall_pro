# Provider Data

How the three native provider formats — Opta F24/F7 + TRACAB, Match XML +
TGV and FIFA EFI — are recognised, normalized, synchronized and exported, side
by side.

Storage, the import dialog and Pitch behaviour are in
[tracking-data.md](./tracking-data.md); file layout, the conversion contract
and Fused Data are in [export-system.md](./export-system.md). A canonical CSV
shares staging and activation but has no adapter of its own; it is not covered
here.

The code calls the set of files a provider delivers for one match a _bundle_
(`ProviderBundleKind`, `detect_provider_bundle`). The interface and these docs
say provider data.

## At a Glance

|                          | F24/F7 + TRACAB                                                       | Match XML + TGV                             | FIFA EFI                                                          |
| ------------------------ | --------------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------- |
| `ProviderBundleKind`     | `opta_f24_tracab_25`                                                  | `opta_match_tgv_10`, `opta_match_tgv_25`    | `fifa`                                                            |
| Adapter                  | `parsers/provider/tracab.rs`                                          | `parsers/provider/tgv.rs`                   | `parsers/provider/fifa.rs`                                        |
| Files                    | F24 events, F7 roster, TRACAB metadata (all XML), TRACAB `.dat`       | Match XML (UTF-16), TGV `.txt`              | event JSON Lines, metadata JSON, a zip of `.enriched` documents   |
| Cadence                  | 25 Hz, declared in the TRACAB metadata                                | 10 or 25 Hz, measured from the file         | 50 Hz; each frame timed by the feed's millisecond clock           |
| Player ids               | two id spaces that have to be linked                                  | one id space                                | one id space                                                      |
| Event clock              | `min`/`sec`, whole seconds, logged by hand                            | `Time`, milliseconds within the period      | milliseconds, stamped about a second late                         |
| Wall clock               | a UTC instant                                                         | local kick-off time, nominal                | a UTC instant                                                     |
| Canonical event types    | pass, shot, own_goal, dribble, tackle, recovery, clearance            | those seven plus carry and reception        | those nine but own_goal, plus eleven more (see [Events](#events)) |
| Event-to-frame link      | sequence alignment, then a trajectory step for clearance and recovery | nearest frame on the shared period clock    | nearest frame after a latency measured per period                 |
| Size of `sync_offset_ms` | seconds                                                               | at most half a frame                        | the latency, about −1 s                                           |
| Event detail columns     | not written                                                           | `opponent_id`, `receiver_id`, `facets_json` | `opponent_id`, `receiver_id`, `facets_json`                       |

## One Pipeline

All three formats run through `import_provider_bundle_blocking`
(`src-tauri/src/commands/provider_import.rs`). The adapter decides what each
stage reads; the order, cancellation points and atomic activation are shared.

| `progress.stage` | What happens                                                                                                                                                                                                                                                                                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `discover`       | `detect_provider_bundle` selects the files and the kind and cross-checks match ids                                                                                                                                                                                                                                                                                        |
| _(metadata)_     | teams, roster, periods, coordinate transforms; the user's identity resolutions are applied                                                                                                                                                                                                                                                                                |
| `events`         | every source event is kept in `provider_raw_events`; mapped ones also become `provider_events` rows                                                                                                                                                                                                                                                                       |
| `tracking`       | frames are streamed in batches of 10,000: gaps filled, coordinates centred, direction normalized                                                                                                                                                                                                                                                                          |
| _(quality)_      | `compute_and_store_provider_quality`; the hard gate may withhold synchronization, never the tracking                                                                                                                                                                                                                                                                      |
| `synchronize`    | the method for the format (see [Synchronization](#synchronization))                                                                                                                                                                                                                                                                                                       |
| `convert`        | `tracking_data.csv`, `event_data.csv` and the manifest under `provider-data/<dataset_id>/exports/`                                                                                                                                                                                                                                                                        |
| `archive`        | waits for the thread that has been archiving since `discover`: the selected files are hashed (SHA-256) into `provider_datasets.manifest_json` and zipped byte for byte under their file names — prefixed with their folder's name when two share one, as a FIFA delivery's subfolders may — or an existing valid archive with identical names, sizes and hashes is reused |
| `validate`       | the staged dataset is checked; the cancellation window closes                                                                                                                                                                                                                                                                                                             |
| `activate`       | the previous dataset is superseded in one transaction; diagnostics are stored in `provider_datasets.diagnostics_json`                                                                                                                                                                                                                                                     |
| `publish`        | the three files are linked or copied into the project root; superseded `exports/`, duplicate `sources.zip` copies, empty folders, and abandoned `staging` rows/directories are then cleaned up                                                                                                                                                                            |

## Recognising the Files

A directory is expanded to its files, hidden ones skipped; a lone `.csv` is a
canonical CSV. Otherwise Match XML + TGV is tried first, then the four-file F24
set, then the three FIFA files. When the selection as given is none of these, the
files of each selected folder's immediate subfolders join it and only the FIFA
files are looked for again: a FIFA delivery keeps its three files in separate
subfolders, beside a video and other material. The formats picked by file name
are never taken from subfolders — in a folder of match folders they would take
each file from whichever match sorts first. A selection that was complete on its
own stays exactly as it was.

| File            | Recognised by                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------------- |
| Match XML       | content: UTF-16 text that contains `<Match ` and `<Events`                                                     |
| TGV tracking    | file name contains `tgv` and ends in `.txt` (case-insensitive)                                                 |
| F24 events      | file name contains `f24` and ends in `.xml`                                                                    |
| F7 roster       | file name contains `f7` and ends in `.xml`                                                                     |
| TRACAB metadata | file name contains `metadata` and ends in `.xml`                                                               |
| TRACAB tracking | file name ends in `.dat`                                                                                       |
| FIFA events     | content: a `.json` file whose first line is an object with `match_run_time_in_ms`, `event_type` and `category` |
| FIFA metadata   | content: a `.json` object of at most 8 MB with `match_id`, `home_team_players` and `away_team_players`         |
| FIFA tracking   | a `.zip` that holds `.enriched` documents                                                                      |
| FIFA timeline   | content: a `.json` object of at most 8 MB whose `rows` each hold `clips`; listed, not imported as data         |

The Match XML probe reads only `.xml` files: it reads a whole file once its
first 4 KB look like UTF-16, and a delivery's match video can look like that.

The Match XML and the FIFA files are recognised by content, the rest by name. A
TGV file the provider named
`SOCCER_GAME_OPT_10FPS$<id>.txt` is the same format and is still not picked up
until `tgv` is in its name. This is a known limit the project owner chose to
keep; do not describe detection as content-based.

The files are rejected, with nothing written, when:

- the F24 match id disagrees with the TRACAB metadata or with F7;
- the Match XML `IdMatch` disagrees with the number of six or more digits in the
  TGV file name;
- a TGV file name says `10fps` or `25fps` and the measured cadence says the
  other;
- the TGV cadence is anything but 100 ms or 40 ms, or the epoch and the period
  clock do not advance by the same amount;
- the FIFA events, metadata and tracking name different matches, one of them
  is missing (the message names it), or the selection holds two of one.

## Players and Teams

**F24/F7 + TRACAB has two id spaces.** Events name Opta F7 player ids; tracking
rows carry only a team flag and a jersey number, which the TRACAB metadata
roster turns into a TRACAB player id (`<team>_<jersey>` when the roster has no
entry). `match_f7_tracab_identities` pairs each F7 player with the TRACAB
players of the same side, using the first kind of evidence that finds anyone:

| Evidence                                                    | Link status                                       |
| ----------------------------------------------------------- | ------------------------------------------------- |
| same provider id, ignoring case and a `p`/`t` before digits | `automatic` if exactly one, otherwise `ambiguous` |
| same jersey number                                          | `proposed` if exactly one, otherwise `ambiguous`  |
| same name after normalization                               | `proposed` or `ambiguous`                         |
| similar name                                                | `proposed` or `ambiguous`                         |
| none                                                        | no link; the player's events keep their F7 id     |

Only an `automatic` link applies itself. Every other F7 player that has a
candidate must be resolved in the import review — a TRACAB player chosen, or the
player explicitly left unmatched — and `apply_provider_identity_resolutions`
fails the import otherwise. Jersey and name are evidence for a proposal, never a
silent match.

Accepted links move the canonical events into the tracking id space
(`merge_provider_game_identities`); `provider_raw_events` keeps the F7 ids. The
alignment measures the distance from an event's player to the ball, so an
unlinked player's events lose that evidence.

**Match XML + TGV has one id space.** `IdActor` in the roster, `IdActor1` and
`IdActor2` on events, and the second field of every TGV actor are the same ids.
There is no review step. The TGV team code also marks goalkeepers (`0`/`1` home
and away outfield, `3`/`4` their goalkeepers).

**FIFA EFI has one id space too.** `from_player_id` and `to_player_id` on
events, `player_id` in the metadata rosters and `playerId` in the tracking are
the same ids. A tracked `Goalkeeper` is a goalkeeper; shirt numbers come from
the metadata roster. The referee and the assistants are not imported.

## Clocks

|                             | F24/F7 + TRACAB                                                            | Match XML + TGV                                                      | FIFA EFI                                                          |
| --------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Event time in the period    | (`min` − the period's start minute) × 60 + `sec`                           | the `Time` attribute, already milliseconds in the period             | `match_run_time_in_ms` − the period's start                       |
| Frame time in the period    | (frame − the period's start frame) ÷ frame rate                            | the period clock written on each line                                | the clock `t` − the period's start                                |
| Periods                     | `iStartFrame`/`iEndFrame` in the TRACAB metadata                           | the period id written on each line                                   | each sample's `halfId`; it starts at its segment's `startTimeUTC` |
| Frames outside every period | kept as period `0` (warm-up, half-time); excluded from QC and alignment    | does not arise: every line names its period                          | does not arise: every sample names its period                     |
| `provider_frame_id`         | the TRACAB frame number, which counts frames since local midnight          | the epoch in milliseconds                                            | the clock `t` in milliseconds                                     |
| `absolute_timestamp_ms`     | local midnight (F24 `game_date_local` and its offset) + frame ÷ frame rate | the epoch as written                                                 | the document's `frameTimeUtc` + `t` − its first `t`               |
| What that wall clock is     | a real instant                                                             | the local kick-off time; the second half starts exactly 60 min later | a real instant                                                    |

The TGV epoch places a frame within the match and does not say when it
happened. Its exported `datetime` therefore carries no offset and the manifest
says `"datetime_reference": "provider_local_clock"`. One video offset cannot
span both halves of a TGV match for the same reason (see
[tracking-data.md](./tracking-data.md#converted-provider-datasets)).

FIFA's `frameCount` is no frame identity: within a period it repeats and jumps
while `t` advances 19–21 ms a sample. Frames are ordered and identified by
`t`, and the zip's documents, kept in name order, are read in `frameTimeUtc`
order. The metadata `kickoff_utc` is no clock either — in the sample delivery
it lies 160 s before the first frame — and its `phase_start` only cross-checks
the segment start, with a warning beyond 2 s.

A FIFA period starts at its first sample, or at its segment start when that is
not later. A period usually opens a document, but it can kick off inside one —
extra time changes ends after a minute's break — so the last document, and
each document the next of which starts in another period, are read whole to
find it. Hidden zip entries, such as the `__MACOSX/…/._x.enriched` copies a
macOS re-zip adds, are no documents.

The exported event `minutes`/`seconds` are the match clock for every feed: the
period time plus `period_start_minutes` (45 for the second half, then 90, 105,
120).

## Coordinates

Everything is stored in metres from the centre of the pitch with the home team
attacking left to right in every period
(`orientation_policy = home_attacks_left_to_right`).

| Source                        | As written                                             | To canonical                                                   |
| ----------------------------- | ------------------------------------------------------ | -------------------------------------------------------------- |
| TRACAB players and ball       | centimetres from the centre                            | ÷ 100, mirrored per period                                     |
| F24 event `x`/`y`             | 0–100 % of the pitch, each team attacking the same way | scaled by the TRACAB pitch size, centred; away events mirrored |
| TGV players and ball          | metres from a corner (`0..length`, `0..width`)         | minus half the pitch, mirrored per period                      |
| Match XML `LocationX/Y`       | centimetres from the centre                            | ÷ 100, mirrored per period                                     |
| Match XML `FieldLength/Width` | centimetres when above 1,000, otherwise metres         | to metres; `105 × 68` when absent                              |
| FIFA players and ball         | centimetres from a corner                              | ÷ 100, minus half a `105 × 68` m pitch, mirrored per period    |
| FIFA event locations          | fractions of the pitch from a corner                   | × 105 and × 68, centred, mirrored per period                   |

The Match XML mixes units: pitch size and event locations in centimetres, TGV
positions in metres. Reading the pitch size as metres inflates every tracking
coordinate a hundredfold.

The FIFA feed states no pitch size, and its event locations are fractions of
one: `105 × 68` m is recorded as a fallback, and another size would move every
event by metres. A FIFA take-on's `x`/`y` is where it ends; its start is
`x_location_start`/`y_location_start`. The `*_mirrored` fields are not read.

Which way a period is played is read from the tracking itself: the sign of the
home team's mean `x` at the period's first frame, provided it is at least 5 m
from the centre. Without that evidence even-numbered periods are assumed
mirrored. For FIFA the team's `playDirection` in the period's first document
decides when the positions do not, and is otherwise only checked: a
disagreement is a warning. Which rule
decided is recorded per period in
`provider_coordinate_transforms`; see
[Attacking-direction normalization](./tracking-data.md#attacking-direction-normalization).
An F24 own goal is additionally placed at the goal of the team it is credited
to: negative `x` for the home team, positive for the away team.

## Frames and Gaps

Every feed keeps its native cadence and is never resampled. A frame missing
inside a period becomes an explicit `is_gap_fill` frame with no players and no
ball, so the timeline stays contiguous and nothing is invented. More than
30,000 consecutive missing frames reject the import: the frame counter itself
cannot be trusted. A TGV step that is not a whole multiple of the cadence is a
rejection, not a gap. A FIFA step above 30 ms within a period is a gap, filled
every 20 ms. A FIFA sample not after the one before it is left out when it
opens a document — an overlapping copy — or repeats that sample exactly; any
other step back on the clock is a rejection.

## Events

Every source event is stored unchanged in `provider_raw_events` and has a row
in the event file. Only these are mapped to a canonical type:

| Canonical                                      | F24 `type_id`                             | Match XML `EventName`                          | FIFA `event`                                                                                                  |
| ---------------------------------------------- | ----------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `pass`                                         | 1, 2                                      | `Pass`, `Cross`, `Pass assist`                 | `pass`, `cross` (subtype `cross`), `throwin` (`throw_in`)                                                     |
| `shot`                                         | 13, 14, 15, 16                            | `Shot on target`, `Shot not on target`, `Goal` | `attempt_at_goal`                                                                                             |
| `own_goal`                                     | 16 with qualifier 28, or 280 = `OWN_GOAL` | `Own Goal`                                     | —                                                                                                             |
| `dribble`                                      | 3                                         | `Running with ball` that has a `DuelType`      | `ball_progression` with style `take_on_*`                                                                     |
| `tackle`                                       | 7                                         | `Tackle`                                       | `tackle`                                                                                                      |
| `carry`                                        | —                                         | `Running with ball` without a `DuelType`       | `ball_progression` with style `step_in_*`                                                                     |
| `reception`                                    | —                                         | `Reception`                                    | `reception`                                                                                                   |
| `recovery`                                     | 8, 49                                     | `Interception`, `Ball recovery`                | `interception` (`interception`)                                                                               |
| `clearance`                                    | 12                                        | `Clearance`, `Clearance uncontrolled`          | `clearance`                                                                                                   |
| `block`                                        | —                                         | —                                              | `block`                                                                                                       |
| `duel`                                         | —                                         | —                                              | `aerial_duel`, `duel`, `physical_duel`, `take_on_against` (subtype `aerial`, `ground`, `physical`, `take_on`) |
| `foul`                                         | —                                         | —                                              | `foul_against`: the fouler; the fouled player is the opponent                                                 |
| `offside`                                      | —                                         | —                                              | `offside`                                                                                                     |
| `free_kick`, `corner`, `goal_kick`, `kick_off` | —                                         | —                                              | `freekick`, `corner`, `goalkick`, `kickoff`: the restart; its delivery is a separate event                    |
| `save`                                         | —                                         | —                                              | `goal_prevention`                                                                                             |
| `pressure`                                     | —                                         | —                                              | `pressing`, `pushing_on` (subtype the same)                                                                   |
| `offer`                                        | —                                         | —                                              | `offer`                                                                                                       |

The first five are the `databallpy-0.7.3` profile and fill `databallpy_event`;
all twenty fill `databallpro_event`. A FIFA `ball_progression` of another
style, and the FIFA names the table leaves out — `possession_outcome`,
`foul_for`, `goal`, `throw`, the referee's and the period events among them —
stay raw and are listed as unmapped.

| Field                  | F24                    | Match XML                                                                                                       | FIFA                                                        |
| ---------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `is_successful`, pass  | `outcome="1"`          | `Blocked="True"` fails; `Pass assist`, or a team-mate's `Reception` next and within 8 s, succeeds; else unknown | `outcome`, below                                            |
| `is_successful`, shot  | true only for a goal   | true only for `Goal`                                                                                            | true for the team's last shot within 5 s before its `goal`  |
| `is_successful`, other | `outcome="1"`          | unknown                                                                                                         | `outcome`, below                                            |
| `end_x`, `end_y`       | qualifiers 140 and 141 | the location of the reception that settled the pass                                                             | `x_location_end`, `y_location_end`                          |
| `receiver_id`          | not in the feed        | the player of that reception                                                                                    | `to_player_id` of a pass                                    |
| `opponent_id`          | not extracted          | `IdActor2`                                                                                                      | of a foul: the other team's `foul_for` player within 1 s    |
| `facets_json`          | empty                  | `DuelType`, `DuelInitiative`, `DuelWinner`, `BodyPart`, `PhaseType`, `StartOfPlay`, `AssistType`, `Blocked`     | every non-null field but ids, clocks, locations and `event` |

A FIFA `outcome` is stated from the actor's team's side. `possession_complete`,
`teammate_reception`, `possession_won`, `possession_out_of_play_won`,
`possession_retained`, `opposition_beaten` and `complete` succeed;
`possession_incomplete`, `possession_out_of_play_lost`, `possession_lost`,
`opposition_retained`, `defensive_intervention` and `incomplete` fail; an
interrupted, missing or other outcome is unknown. A shot saved or blocked
before a scored rebound fails: the goal counts for the rebound only.

FIFA ids and clocks are read as integers, whole floats or numeric strings
alike, so `7.0` from a float column is the id `7`. An event without
`match_run_time_in_ms` stays a raw row only: it has no place in its period.

`provenance_json` on each canonical row says which fields were provided and
which were derived.

## FIFA Coded Timelines

A FIFA delivery's events folder can also hold the Sportscode-style timelines
FIFA coded the match video with, a full and a lite export that differ only in
how many label attributes they keep. While it looks for the three FIFA files,
the detection lists each timeline in `ProviderBundlePreflight.timelines`: its
path, size, rows, clips, attributes, team codes with the side each one takes,
and how many annotations each kind of row of each team would become. A
timeline is not part of the dataset: it is not in `files`, not archived and not
hashed, so it changes neither the manifest nor the reuse of an archive. Only
FIFA data lists timelines.

The import dialog shows `FifaTimelineSelection` when there are any: the
timeline (the one with the most attributes; none while the project's video
synchronization offset is 0), the kinds of row and the team codes, each with
its side. When the provider import ends imported or unchanged,
`annotationStore.importFifaTimeline` calls `import_fifa_timeline`; when it
fails, no timeline is imported. The
import is one undo step: undo and redo swap the created and the replaced
annotations through `replace_annotations`, one transaction each way.

`parsers/fifa_timeline.rs` holds the format and the placement as pure
functions; `commands/fifa_timeline.rs` reads the inputs and writes.

- **Sides.** Each team code is home or away. The detection decides it from
  the delivery's metadata (`with_sides`, `code_sides`): the side of the team
  most of the code's player rows match by shirt number and a name word, else
  that of a team whose id or name is the code. The dialog shows each code's
  side by the team's name, and the user can change it; two codes cannot take
  the same side, and a chosen code without a side keeps the import disabled
  (`undecidedTeams`). `FifaTimelineOptions.teams` carries each chosen code with
  its side. The team names edited in the dialog are applied before the
  metadata is parsed, so a player row's category is the name the user sees.
- **Rows.** `<team>_<phase>` with one of the ten phases is a phase row,
  `<team>_<number> <name>` a player row, anything else an event row; a name
  without `_` (`KICK OFF`) has no team code and follows the event rows. A row
  becomes annotations in the shape of the FIFA template's buttons, with the
  row's side as their `team` (`row_tag`):
  - a phase: category `In Possession` for the phases with the ball (BUILD UP,
    PROGRESSION, FINAL THIRD, COUNTER ATTACK, ATTACKING TRANSITION) and
    `Out of Possession` for those without it (PRESS, BLOCK, COUNTER PRESS,
    DEFENSIVE TRANSITION, RECOVERY), from the row's team's side, subcategory
    the phase, and an empty label;
  - a player: category the team's name in the dataset (else the code),
    subcategory the player as the roster spells them, `<number> <name>` (else
    as FIFA does), and an empty label;
  - an event: category and label the type, the name without the team code, and
    no team for a name without one.

  A name with `;` refuses the import.

- **Labels.** Each label is a qualifier `category: name`, each of its
  attributes one more (`2.0` is written `2`); a `;` or `|` becomes `/` and is
  counted.
- **Padding.** A player clip runs from 3 s before its first label to 3 s after
  its last, a phase clip from 2 s before the phase to 2 s after it. Each
  distinct label time of a player or event clip becomes a point annotation
  with that moment's labels; an event clip without label times stays whole; a
  phase loses 2 s at each end, or keeps its whole clip when that leaves no
  frame. A team's phases may still overlap across rows: FIFA codes a defensive
  transition alongside a counter-press, and lets one phase hand over to the
  next over a few seconds. In the sample about 120 pairs a team remain, none
  from a clip too short to trim; they are kept as delivered.
- **Placement.** Timeline times are on the clock of the video FIFA coded,
  which need not be the project's video (in the sample delivery it started
  4 min 49 s later), so they go through the data:
  1. the most common difference, in 0.1 s bins smoothed over their neighbours,
     between each player label and the events of the same player
     (`provider_raw_events`, on the data clock: period time plus the period's
     start, a frame's timestamp minus its period time) gives the timeline's
     clock on the event clock, refined to the median of the labels within
     0.2 s of an event. Player rows meet the roster by a vote of shirt number
     and name for each team code, then by number. Fewer than 90 % matching, or
     two periods' own estimates more than 0.5 s apart, refuse the import;
  2. the period's event latency — the median `sync_offset_ms` of its
     `fifa_latency_v1` events — moves that to the frame that shows the action;
  3. video time = (data time − sync offset) ÷ drift rate, with the project's
     current synchronization, and the frame is the one the player shows then
     (`VideoClock::frame_at_seconds`, the player's `frameOfTime`), from the
     cached frame index or else the player's frame rate. A point outside the
     video is left out and counted; a range is cut at the video's ends.

  The annotations do not follow a later change of the synchronization:
  importing the files again places them anew. Saving a changed
  synchronization in a project with `FIFA` annotations says so
  (`sync.fifaReminder`, from `trackingStore.saveSyncParams`, which the Save,
  Reset and align buttons all go through).

- **Coder.** Annotations carry the coder `FIFA` and, as their kind, the
  scheme `FIFA-phase-v2`, `FIFA-event-v2` or `FIFA-player-v2`
  (`fifaKindOf`); one transaction replaces the project's earlier `FIFA`
  annotations, those of the first format (`FIFA-timeline-v1`, kind and team
  code in the label) included, and leaves every other coder's alone. Nothing
  reads a FIFA annotation's label for its kind or team.
- **On the Timeline.** A row holds one phase, event type or player for both
  teams, read from these fields; overlaps are compared within one coder and
  team.
  See [Timeline hierarchy consumption](./code-window.md#timeline-hierarchy-consumption).
- **Names.** The interface calls these annotations FIFA phases, FIFA events
  and FIFA players, and the provider's canonical events Event data
  (`analysis.stats.*`, `export.providerEvents`): the same action can appear in
  both, and nothing pairs them.

## Quality Gate

The same `databallpy-0.7.3-qc-v1` report runs for every feed after tracking is
staged. Its warnings never block anything. Its one hard gate — more than 30
seconds of live play with fewer than seven players on a side or no usable ball
— withholds synchronization while the tracking is still activated. The
thresholds are in
[Native provider quality gate](./tracking-data.md#native-provider-quality-gate).

## Synchronization

|                  | F24/F7 + TRACAB                                                                                | Match XML + TGV                                            | FIFA EFI                                                                                                                                                                   |
| ---------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Why this method  | the event clock is whole seconds and hand-logged, so it cannot name a frame                    | both clocks are milliseconds on the same period clock      | the event clock is milliseconds but runs a constant latency behind the tracking                                                                                            |
| Step 1           | `databallpy_nw_stable_v1`: order-preserving alignment of pass, shot, own_goal, dribble, tackle | `tgv_period_clock_direct_100ms` or `_40ms`, every type     | `fifa_latency_v1`: per period, the offset (−3…+3 s in 20 ms steps) at which passes and receptions lie nearest their players by median; every type linked at it             |
| Step 2           | `databallpro_v1`: clearance and recovery from ball and player trajectories                     | —                                                          | —                                                                                                                                                                          |
| A link is        | the frame the alignment chose within the event's batch                                         | the nearest frame of the same period, the earlier on a tie | the nearest frame of the same period within 100 ms of the corrected time                                                                                                   |
| Left unlinked    | other types; a clearance or recovery whose touch cannot be singled out                         | an event more than half a frame from every frame           | every event when no period has 50 scored events within a 0.5 m median; a period with frames but no estimate of its own borrows another's; one without frames links nothing |
| `sync_certainty` | the similarity at the chosen frame (step 1), an alignment score (step 2)                       | `1 − \|offset\| ÷ frame interval`                          | `1 − min(d, 2 m) ÷ 2 m`, `d` the event location's distance from its player at the frame; empty without both                                                                |

The four methods are separate functions that each write only their own events
(`db/provider_sync.rs`, `sync/`, `db/provider.rs`,
`db/provider_latency_sync.rs`). The FIFA method logs each period's latency and
each type's median `d`, and warns for a type above 1 m: in the sample delivery
only `foul`, whose location is the fouled player's. The method stored on an
event is the only record of what linked it; the export manifest counts them.
Kernel, similarity terms and measured accuracy are in
[tracking-data.md](./tracking-data.md#canonical-event-profiles).

`sync_offset_ms` is the linked frame's period time minus the event's period
time. For TGV it is bounded by half a frame. For F24 it is the gap between a
hand-logged whole-second clock and a 40 ms tracking clock: on the widest of
three full matches the middle 90 % of passes lie between −2.6 s and +1.6 s. It
is a screening value — a link several seconds out deserves a look — and not an
error measure. For FIFA it is the latency: −1,040 ms in both periods of the
sample delivery.

## Exported Files

The projection, the CSV/JSON contract and publication are in
[Provider Data Conversion](./export-system.md#provider-data-conversion). What
differs by feed:

|                                    | F24/F7 + TRACAB          | Match XML + TGV          | FIFA EFI            |
| ---------------------------------- | ------------------------ | ------------------------ | ------------------- |
| tracking `frame`                   | TRACAB frame number      | epoch in milliseconds    | the clock `t`       |
| tracking `datetime`                | RFC 3339 with its offset | no offset                | RFC 3339 in UTC     |
| event `original_annotation_id`     | the F24 event `id`       | `<period>-<row ordinal>` | the FIFA `event_id` |
| event `event_type_id`              | the F24 `type_id`        | empty                    | empty               |
| event `opponent_id`, `receiver_id` | not written              | written                  | written             |
| event `facets_json` (last column)  | not written              | written                  | written             |
| manifest `datetime_reference`      | `utc`                    | `provider_local_clock`   | `utc`               |
| manifest `synchronization_methods` | two entries              | one entry                | one entry           |

These three columns are decided by the dataset's adapter
(`has_event_detail_columns` in `provider_export.rs`, from its
`ProviderBundleKind`), not by whether a row has a value, so the columns of a
file depend only on where the data came from.

`event_id` — the raw event's ordinal — is the one event identity, in
`provider_events` and in every exported file. The event file writes
`provider_events.event_id` itself, the number the tracking file lists, and
falls back to the raw ordinal only for a raw event that has no canonical one.
`tracking_frame` in the event file equals `canonical_frame_id` in the tracking
file, and `databallpro_event_ids` lists the `event_id` of each event on a frame
in the order of `databallpro_event`.

The format is named `databallpro-export-1` (`PROVIDER_EXPORT_SCHEMA_VERSION`).
The application is in closed testing, so a column change does not rename it;
the name moves on only for changes made after public release.

## What an Adapter Must Deliver

The shared stages assume these of any adapter, and a new format has to meet
them rather than special-case the stages:

- every source event retained unchanged, mapped or not;
- positions in metres from the centre with the home team attacking left to
  right, and a `provider_coordinate_transforms` row saying how each period got
  there;
- event players in the same id space as the tracking players;
- an `event_id` for each canonical event that is unique in the dataset — the
  raw event's ordinal;
- event and frame times in milliseconds on one period clock;
- its own `sync_method` name, changed whenever a link could move;
- any column only it fills gated on the dataset format in the event
  projection.

## Checking an Import Against Its Sources

`import_a_local_bundle_into_a_kept_folder` (ignored test in
`commands/provider_import.rs`) runs the real import on provider files outside the
repository and keeps the project folder:

```bash
DBP_IMPORT_BUNDLE=<folder of the files> DBP_IMPORT_PROJECT=<empty dir> \
  cargo test --release --lib import_a_local_bundle_into_a_kept_folder -- --ignored --nocapture
```

`verify_import_f24_tracab.py` and `verify_import_tgv.py` in
`openspec/changes/add-trajectory-event-sync/reference/`, and
`verify_import_fifa.py` in `openspec/changes/archive/2026-12-24-add-fifa-efi-bundle-import/reference/`,
then re-parse the source files with code that shares nothing with the
application and compare the database and the three exported files against
them. The FIFA one prints counts and rounded aggregates only, because that
data is licensed to stay on the user's machine.

## Common Mistakes

- ❌ Treating a jersey or name match as applied. ✅ Only `automatic` id matches
  are; the rest wait for the user.
- ❌ Reading a TGV `datetime` as UTC, or carrying a first-half video offset
  into the second half. ✅ The clock is local and nominal.
- ❌ Reading `sync_offset_ms` as synchronization error. ✅ It is the difference
  between two clocks.
- ❌ Running the sequence alignment on TGV, or the clock link on F24. ✅ Each
  method depends on what its feed's event clock can and cannot say.
- ❌ Identifying a FIFA frame by `frameCount`, or reading the zip's documents
  in name order. ✅ The clock `t` identifies and orders the frames.
- ❌ Linking FIFA events on their own clock. ✅ It stamps events about a second
  late; the latency is measured per period.
- ❌ Searching subfolders for the formats picked by file name. ✅ Only the
  FIFA files, recognised by content, are looked for there.
- ❌ Looking for a `canonical_event_id`, or building ids like `event-12`. ✅
  There is one identity, the integer `event_id`, in the database and in the
  files alike.
- ❌ Renaming the export format for a pre-release column change. ✅ It stays
  `databallpro-export-1` until public release.
- ❌ Changing what a canonical value means and leaving
  `PROVIDER_NORMALIZATION_VERSION` alone. ✅ Stored rows carry it; a new rule
  takes a new name (`databallpro-2` for the Match XML outcome rule).
- ❌ Storing a CSV `datetime` that has no offset as absolute time. ✅ It is a
  local clock: it spaces the frames and is never exported as an instant.
