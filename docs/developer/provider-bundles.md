# Provider Bundles

How the two native provider formats — Opta F24/F7 + TRACAB and Match XML +
TGV — are recognised, normalized, synchronized and exported, side by side.

Storage, the import dialog and Pitch behaviour are in
[tracking-data.md](./tracking-data.md); file layout, the conversion contract
and Fused Data are in [export-system.md](./export-system.md). A single
canonical CSV is a third bundle kind that shares staging and activation but has
no adapter of its own; it is not covered here.

## At a Glance

|                              | F24/F7 + TRACAB                                                       | Match XML + TGV                             |
| ---------------------------- | --------------------------------------------------------------------- | ------------------------------------------- |
| `ProviderBundleKind`         | `opta_f24_tracab_25`                                                  | `opta_match_tgv_10`, `opta_match_tgv_25`    |
| Adapter                      | `parsers/provider/tracab.rs`                                          | `parsers/provider/tgv.rs`                   |
| Files                        | F24 events, F7 roster, TRACAB metadata (all XML), TRACAB `.dat`       | Match XML (UTF-16), TGV `.txt`              |
| Cadence                      | 25 Hz, declared in the TRACAB metadata                                | 10 or 25 Hz, measured from the file         |
| Player ids                   | two id spaces that have to be linked                                  | one id space                                |
| Event clock                  | `min`/`sec`, whole seconds, logged by hand                            | `Time`, milliseconds within the period      |
| Wall clock                   | a UTC instant                                                         | local kick-off time, nominal                |
| Canonical event types        | pass, shot, own_goal, dribble, tackle, recovery, clearance            | those seven plus carry and reception        |
| Event-to-frame link          | sequence alignment, then a trajectory step for clearance and recovery | nearest frame on the shared period clock    |
| Size of `sync_offset_ms`     | seconds                                                               | at most half a frame                        |
| Columns only this feed fills | —                                                                     | `opponent_id`, `receiver_id`, `facets_json` |

## One Pipeline

Both formats run through `import_provider_bundle_blocking`
(`src-tauri/src/commands/provider_import.rs`). The adapter decides what each
stage reads; the order, cancellation points and atomic activation are shared.

| `progress.stage` | What happens                                                                                                                                                                                   |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `discover`       | `detect_provider_bundle` selects the files and the kind and cross-checks match ids                                                                                                             |
| `archive`        | the selected files are hashed (SHA-256) into `provider_datasets.manifest_json` and zipped byte for byte — or an existing valid archive with identical file names, sizes and hashes is reused   |
| _(metadata)_     | teams, roster, periods, coordinate transforms; the user's identity resolutions are applied                                                                                                     |
| `events`         | every source event is kept in `provider_raw_events`; mapped ones also become `provider_events` rows                                                                                            |
| `tracking`       | frames are streamed in batches of 10,000: gaps filled, coordinates centred, direction normalized                                                                                               |
| _(quality)_      | `compute_and_store_provider_quality`; the hard gate may withhold synchronization, never the tracking                                                                                           |
| `synchronize`    | the method for the bundle kind (see [Synchronization](#synchronization))                                                                                                                       |
| `convert`        | `tracking_data.csv`, `event_data.csv` and the manifest under `provider-data/<dataset_id>/exports/`                                                                                             |
| `validate`       | the staged dataset is checked; the cancellation window closes                                                                                                                                  |
| `activate`       | the previous dataset is superseded in one transaction; diagnostics are stored in `provider_datasets.diagnostics_json`                                                                          |
| `publish`        | the three files are linked or copied into the project root; superseded `exports/`, duplicate `sources.zip` copies, empty folders, and abandoned `staging` rows/directories are then cleaned up |

## Recognising a Bundle

A directory is expanded to its files; a lone `.csv` is a canonical CSV. Otherwise
Match XML + TGV is tried first, then the four-file F24 set.

| File            | Recognised by                                                  |
| --------------- | -------------------------------------------------------------- |
| Match XML       | content: UTF-16 text that contains `<Match ` and `<Events`     |
| TGV tracking    | file name contains `tgv` and ends in `.txt` (case-insensitive) |
| F24 events      | file name contains `f24` and ends in `.xml`                    |
| F7 roster       | file name contains `f7` and ends in `.xml`                     |
| TRACAB metadata | file name contains `metadata` and ends in `.xml`               |
| TRACAB tracking | file name ends in `.dat`                                       |

Only the Match XML is recognised by content. A TGV file the provider named
`SOCCER_GAME_OPT_10FPS$<id>.txt` is the same format and is still not picked up
until `tgv` is in its name. This is a known limit the project owner chose to
keep; do not describe detection as content-based.

A bundle is rejected, with nothing written, when:

- the F24 match id disagrees with the TRACAB metadata or with F7;
- the Match XML `IdMatch` disagrees with the number of six or more digits in the
  TGV file name;
- a TGV file name says `10fps` or `25fps` and the measured cadence says the
  other;
- the TGV cadence is anything but 100 ms or 40 ms, or the epoch and the period
  clock do not advance by the same amount.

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

## Clocks

|                             | F24/F7 + TRACAB                                                            | Match XML + TGV                                                      |
| --------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Event time in the period    | (`min` − the period's start minute) × 60 + `sec`                           | the `Time` attribute, already milliseconds in the period             |
| Frame time in the period    | (frame − the period's start frame) ÷ frame rate                            | the period clock written on each line                                |
| Periods                     | `iStartFrame`/`iEndFrame` in the TRACAB metadata                           | the period id written on each line                                   |
| Frames outside every period | kept as period `0` (warm-up, half-time); excluded from QC and alignment    | does not arise: every line names its period                          |
| `provider_frame_id`         | the TRACAB frame number, which counts frames since local midnight          | the epoch in milliseconds                                            |
| `absolute_timestamp_ms`     | local midnight (F24 `game_date_local` and its offset) + frame ÷ frame rate | the epoch as written                                                 |
| What that wall clock is     | a real instant                                                             | the local kick-off time; the second half starts exactly 60 min later |

The TGV epoch places a frame within the match and does not say when it
happened. Its exported `datetime` therefore carries no offset and the manifest
says `"datetime_reference": "provider_local_clock"`. One video offset cannot
span both halves of a TGV match for the same reason (see
[tracking-data.md](./tracking-data.md#converted-provider-datasets)).

The exported event `minutes`/`seconds` are the match clock for both feeds: the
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

The Match XML mixes units: pitch size and event locations in centimetres, TGV
positions in metres. Reading the pitch size as metres inflates every tracking
coordinate a hundredfold.

Which way a period is played is read from the tracking itself: the sign of the
home team's mean `x` at the period's first frame, provided it is at least 5 m
from the centre. Without that evidence even-numbered periods are assumed
mirrored. Which rule decided is recorded per period in
`provider_coordinate_transforms`; see
[Attacking-direction normalization](./tracking-data.md#attacking-direction-normalization).
An F24 own goal is additionally placed at the goal of the team it is credited
to: negative `x` for the home team, positive for the away team.

## Frames and Gaps

Both feeds keep their native cadence and are never resampled. A frame missing
inside a period becomes an explicit `is_gap_fill` frame with no players and no
ball, so the timeline stays contiguous and nothing is invented. More than
30,000 consecutive missing frames reject the import: the frame counter itself
cannot be trusted. A TGV step that is not a whole multiple of the cadence is a
rejection, not a gap.

## Events

Every source event is stored unchanged in `provider_raw_events` and has a row
in the event file. Only these are mapped to a canonical type:

| Canonical   | F24 `type_id`                             | Match XML `EventName`                          |
| ----------- | ----------------------------------------- | ---------------------------------------------- |
| `pass`      | 1, 2                                      | `Pass`, `Cross`, `Pass assist`                 |
| `shot`      | 13, 14, 15, 16                            | `Shot on target`, `Shot not on target`, `Goal` |
| `own_goal`  | 16 with qualifier 28, or 280 = `OWN_GOAL` | `Own Goal`                                     |
| `dribble`   | 3                                         | `Running with ball` that has a `DuelType`      |
| `tackle`    | 7                                         | `Tackle`                                       |
| `carry`     | —                                         | `Running with ball` without a `DuelType`       |
| `reception` | —                                         | `Reception`                                    |
| `recovery`  | 8, 49                                     | `Interception`, `Ball recovery`                |
| `clearance` | 12                                        | `Clearance`, `Clearance uncontrolled`          |

The first five are the `databallpy-0.7.3` profile and fill `databallpy_event`;
all nine fill `databallpro_event`.

| Field                  | F24                    | Match XML                                                                                                       |
| ---------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------- |
| `is_successful`, pass  | `outcome="1"`          | `Blocked="True"` fails; `Pass assist`, or a team-mate's `Reception` next and within 8 s, succeeds; else unknown |
| `is_successful`, shot  | true only for a goal   | true only for `Goal`                                                                                            |
| `is_successful`, other | `outcome="1"`          | unknown                                                                                                         |
| `end_x`, `end_y`       | qualifiers 140 and 141 | the location of the reception that settled the pass                                                             |
| `receiver_id`          | not in the feed        | the player of that reception                                                                                    |
| `opponent_id`          | not extracted          | `IdActor2`                                                                                                      |
| `facets_json`          | empty                  | `DuelType`, `DuelInitiative`, `DuelWinner`, `BodyPart`, `PhaseType`, `StartOfPlay`, `AssistType`, `Blocked`     |

`provenance_json` on each canonical row says which fields were provided and
which were derived.

## Quality Gate

The same `databallpy-0.7.3-qc-v1` report runs for both feeds after tracking is
staged. Its warnings never block anything. Its one hard gate — more than 30
seconds of live play with fewer than seven players on a side or no usable ball
— withholds synchronization while the tracking is still activated. The
thresholds are in
[Native provider quality gate](./tracking-data.md#native-provider-quality-gate).

## Synchronization

|                  | F24/F7 + TRACAB                                                                                | Match XML + TGV                                            |
| ---------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Why this method  | the event clock is whole seconds and hand-logged, so it cannot name a frame                    | both clocks are milliseconds on the same period clock      |
| Step 1           | `databallpy_nw_stable_v1`: order-preserving alignment of pass, shot, own_goal, dribble, tackle | `tgv_period_clock_direct_100ms` or `_40ms`, every type     |
| Step 2           | `databallpro_v1`: clearance and recovery from ball and player trajectories                     | —                                                          |
| A link is        | the frame the alignment chose within the event's batch                                         | the nearest frame of the same period, the earlier on a tie |
| Left unlinked    | other types; a clearance or recovery whose touch cannot be singled out                         | an event more than half a frame from every frame           |
| `sync_certainty` | the similarity at the chosen frame (step 1), an alignment score (step 2)                       | `1 − \|offset\| ÷ frame interval`                          |

The three methods are separate functions that each write only their own events
(`db/provider_sync.rs`, `sync/`, `db/provider.rs`). The method stored on an
event is the only record of what linked it; the export manifest counts them.
Kernel, similarity terms and measured accuracy are in
[tracking-data.md](./tracking-data.md#canonical-event-profiles).

`sync_offset_ms` is the linked frame's period time minus the event's period
time. For TGV it is bounded by half a frame. For F24 it is the gap between a
hand-logged whole-second clock and a 40 ms tracking clock: on the widest of
three full matches the middle 90 % of passes lie between −2.6 s and +1.6 s. It
is a screening value — a link several seconds out deserves a look — and not an
error measure.

## Exported Files

The projection, the CSV/JSON contract and publication are in
[Provider Data Conversion](./export-system.md#provider-data-conversion). What
differs by feed:

|                                    | F24/F7 + TRACAB          | Match XML + TGV          |
| ---------------------------------- | ------------------------ | ------------------------ |
| tracking `frame`                   | TRACAB frame number      | epoch in milliseconds    |
| tracking `datetime`                | RFC 3339 with its offset | no offset                |
| event `original_annotation_id`     | the F24 event `id`       | `<period>-<row ordinal>` |
| event `event_type_id`              | the F24 `type_id`        | empty                    |
| event `opponent_id`, `receiver_id` | not written              | written                  |
| event `facets_json` (last column)  | not written              | written                  |
| manifest `datetime_reference`      | `utc`                    | `provider_local_clock`   |
| manifest `synchronization_methods` | two entries              | one entry                |

The three TGV-only columns are decided by the dataset's adapter
(`is_match_tgv` in `provider_export.rs`, from its `ProviderBundleKind`), not by
whether a row has a value, so the columns of a file depend only on where the
data came from.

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
`commands/provider_import.rs`) runs the real import on a bundle outside the
repository and keeps the project folder:

```bash
DBP_IMPORT_BUNDLE=<bundle dir> DBP_IMPORT_PROJECT=<empty dir> \
  cargo test --release --lib import_a_local_bundle_into_a_kept_folder -- --ignored --nocapture
```

`verify_import_f24_tracab.py` and `verify_import_tgv.py` in
`openspec/changes/add-trajectory-event-sync/reference/` then re-parse the
source files with code that shares nothing with the application and compare
the database and the three exported files against them.

## Common Mistakes

- ❌ Treating a jersey or name match as applied. ✅ Only `automatic` id matches
  are; the rest wait for the user.
- ❌ Reading a TGV `datetime` as UTC, or carrying a first-half video offset
  into the second half. ✅ The clock is local and nominal.
- ❌ Reading `sync_offset_ms` as synchronization error. ✅ It is the difference
  between two clocks.
- ❌ Running the sequence alignment on TGV, or the clock link on F24. ✅ Each
  method depends on what its feed's event clock can and cannot say.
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
