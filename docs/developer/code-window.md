# Code Window

The Code Window provides a visual button-based annotation interface in a
standalone Tauri window or embedded in the Pitch panel. `CodeButton[]` serves as
the **unified data model** for all annotation categories, labels, and keyboard shortcuts.

## Unified Data Model

Previously, annotations used two separate systems (Coding Scheme hierarchy + Code Window flat buttons). Now `CodeButton` is the single source of truth:

| CodeButton field | Maps to Annotation field               |
| ---------------- | -------------------------------------- |
| `category`       | `category` (e.g., "Attack", "Defense") |
| `subcategory`    | `subcategory` (e.g., "Set Play")       |
| `label`          | `label` (e.g., "Corner Kick")          |
| `shortcut`       | Keyboard shortcut key                  |
| `color`          | Button display color                   |

### Timeline hierarchy consumption

The Timeline reads the active `CodeWindowLayout` and the project's annotations
as presentation metadata. It does not mutate annotations or persist a separate
hierarchy. Its row header follows what the annotations carry, not where the
project's data came from:

- buttons with `buttonType: "text"` are layout headings and are excluded;
- buttons with `buttonType: "tag"` or no `buttonType` are real annotation
  buttons;
- when at least one real button has non-empty `category` and `subcategory`
  values, or an annotation of the project has a subcategory
  (`hasSubcategories`), the Timeline offers Category/Subcategory row grouping:
  the header names the grouping and a click switches it. Changing to a flat
  layout keeps the grouping of annotations already filed by subcategory. The
  choice is remembered for each project (`uiStore.timelineGroupingModes`);
- without either — no `code-window.json` or real buttons that use
  `category + label`, and no annotation with a subcategory — the Timeline
  remains grouped by Category and its header names Category, with nothing to
  switch to;
- FIFA annotations of the current import format — FIFA's coded
  timeline, whose kind is its scheme version (`fifaKindOf`: `FIFA-phase-v2`,
  `FIFA-event-v2`, `FIFA-player-v2`, coder `FIFA`) — have rows of their own
  after the others (`fifaTrackGroups`): phases, then events, then players, each
  while its source shows (below). The header does not switch them, and their
  subcategories do not make it switchable.

  A FIFA row holds one type for both teams, read from the fields the import
  wrote: a phase by its subcategory, in FIFA's order — the five with the ball,
  then the five without; an event by its category, the type; a player by its
  subcategory, keyed with the team so two teams' players never share a row —
  the home team's first by shirt number, then the away team's. A team's phases
  can overlap across rows as FIFA coded them (see
  [provider-data.md](./provider-data.md#fifa-coded-timelines)).

While both teams show, a clip with a team takes its team's color, home red and
away blue as on the Pitch (`teamColor`); one without keeps its tag's. A row may
hold both teams' clips, so a clip's tooltip names its team first, as the select
does (`clipContext`).

FIFA annotations of the first import format (`FIFA-timeline-v1`, kind and team
code in the row name) are not read for kind or team: they show as plain rows,
grouped as other coders' are, and the header shows a hint to import the
timeline again (`TimelineRows.legacyFifa`), which replaces them.

Annotations coded with a FIFA template are yours, not FIFA's: they follow the
Category/Subcategory grouping, and the team choice by the team their button
recorded or a team button set.

Other rows are ordered by name, numbers within a name by value (`Player 2`
before `Player 10`).

Switching the grouping only moves existing clips between displayed rows. Clip labels, start/end frames, annotation records, and the Code Window
layout are unchanged. In Category mode, a clip tooltip shows its subcategory
and frame range; in Subcategory mode it shows its category and frame range,
after the team of a clip that has one.
The label remains visible inside the clip and is not repeated in the tooltip.

The header's control is `TimelineRowControl`, fed a `TimelineRows` value: the
grouping, whether it can switch, and the old-format hint. The Matrix window
shows the same control (below).

### Find and filter

One toolbar control (`TimelineFilterMenu`) goes to a frame and filters the
annotations. A typed whole number offers that frame first, so number and Enter
go there; the same text also searches the lists below it. Its filter
(`TimelineFilter`, `utils/timelineFilter.ts`) has these parts, which must all
pass:

- `sources`: any of the user's annotations (`null`, other coders' and the old
  FIFA format included) and FIFA's kinds. Left out it means the usual ones, the
  user's and the first FIFA kind there is, phases before events before players
  (`defaultSources`); one source always stays. Without FIFA annotations there is
  nothing to choose and the menu shows no sources;
- `team`: home or away by the active dataset's names (`teamLabel`), left out for
  both. An annotation without a team (`KICK OFF`) passes for either. Offered
  while any annotation has a team;
- `time`: a half or a quarter of an hour, by where the annotation starts.
  Offered while the dataset has both halves (`hasHalves`);
- `codes`: paths from the category down (`[category, subcategory | null,
label]`), any of which passes; a shorter path stands for all below it. Each
  names its source, so FIFA's `In Possession` is not the user's. `codeOptions`
  builds the trees from the annotations, never from the layout; the menu shows
  them closed until opened or searched, a dash marking a choice inside; and
  `toggledCode` keeps a parent's other children when one of them goes;
- `qualifiers`: choices of one group combine with OR, groups with AND; a
  group's "(None)" passes annotations without a qualifier of that group. The
  list holds the qualifiers of the annotations the other parts leave, in
  `qualifierOrder`: the Code Window's buttons top to bottom then left to right,
  then names with numbers by value, those without a group last;
- `hasNotes` and `openEnded` (no end frame).

A choice no annotation carries any more stays listed, so that it can be undone.
`uiStore.timelineFilters` remembers the filter for each project.
It is the one filter of the project: the Matrix window and the four analysis
dialogs read and change the same one. The FIFA kind and team remembered by earlier versions
(`timelineFifaFilters`) become its sources and team when the store loads.

Read it with `useTimelineFilter(projectId)`, never from the store: `resolveFilter`
leaves out what the project cannot tell apart — a source, team or time it no
longer has — and the codes of the sources not shown, unless no code would be
left. The hook also returns the annotations that pass (`passing`) and what the
menu offers (`options`), which the Matrix window gets in its snapshot.
`TimelineFilterBar` names the parts above the rows, each removable.

What passes is counted: overlap detection and the matrix use it. The Timeline
draws it plus the annotation being recorded (`pendingAnnotationId`) and the
selected one, so that a clip does not vanish while it is worked on. When nothing is drawn under a
filter, the row header says so and offers to clear it.

Keep what is derived from the annotations in that hook: a call in
`TimelinePanel`'s markup that takes one of these arrays, or an object made by a
call before the overlaps, keeps the React Compiler from memoizing them.

### Qualifier matrix window

`openMatrixWindow()` (`src/lib/matrix-window.ts`) opens, or focuses, the
`qualifier-matrix` window (`/?window=matrix`, capability
`src-tauri/capabilities/matrix-window.json`), from the Timeline toolbar and the
Code menu. The main window computes everything; the Matrix window only shows
snapshots and sends requests (see
[cross-window-sync.md](./cross-window-sync.md#qualifier-matrix-window)):

- `TimelinePanel` hands its rows of the filtered annotations, its
  `TimelineRows` and the filter to `qualifierMatrixStore` (`source`), null
  without a project.
- `buildQualifierMatrix` makes a row per Timeline row and a column per
  qualifier those rows' annotations carry, in `qualifierOrder`; a cell counts
  the row's annotations carrying the qualifier, the total column the row's
  annotations, the total row the sums. Each source has its own `MatrixSection`
  with its own total row (`{ source }` in a request or a list), so FIFA's
  annotations never add to the user's. Hidden groups
  (`uiStore.timelineMatrixHiddenGroups`, per project, `null` for no group) drop
  their columns. `matrixTsv` writes the copied text.
- A number plays what it counts (`matrixAnnotations`, ordered by
  `playlistOrder`) through `clipPlaylistStore`: each annotation is selected —
  so the details and the qualifier buttons follow it — and played from its
  start to its end frame, or 3 s either side without an end frame
  (`playRange`). `useClipPlaylist`, mounted by the Timeline, follows the
  playhead (`playlistStep`): the next annotation at the end of one, a pause
  after the last; the list ends when the playhead moves more than a second
  away, a tag change starts, another project opens or the video goes. Pausing
  keeps it. The list's bar (`ClipPlaylistBar`) shows in the Timeline toolbar
  and in the Matrix window.
- Playing goes through `playbackStore.requestPlayback`, which `VideoPanel`
  carries out once per request. While a seek is in flight the player does not
  publish older presented frames, so a list's own jumps are not taken for the
  user moving away.

### Descriptive statistics colors

For custom annotations the Sunburst chart looks up the selected path in
the Code Window's Category/Subcategory/Label hierarchy. The first matching
Tag in layout order supplies each color. Missing paths inherit the nearest
parent color or a stable color derived from the first level. Text and
qualifier buttons do not supply colors.

Imported sources use value names independently of the active layout.
Resolved team sectors use red for home and blue for away. Sankey links use
the origin's color. See [Descriptive Statistics](./tracking-data.md#descriptive-statistics)
for the source and video selection rules.

## Architecture

### Window placement and closing

`uiStore` persists only `codeWindowEmbedded` in localStorage, with writes owned
by the main window. A new session restores the embedded Pitch layout when a
project opens. Detaching saves `false`; failed detaching restores the previous
embedded state. Temporary dialogs and `codeWindowOpen` are not restored.

Embedding awaits `cross:embed-code-window` emission before requesting close.
The standalone mirror awaits its `closed` notification inside Tauri's
`onCloseRequested` handler. Tauri v2 destroys the window after that handler
returns, so `code-window.json` capabilities require both
`core:window:allow-close` and `core:window:allow-destroy`.

Keep `onCloseRequested` notification-only: calling `close()` inside it would
request another close event. The SDK calls `destroy()` after the async handler
finishes; notification errors are caught so an unavailable main window does not
block native closing. The destroy permission is scoped to `code-window`.

`src/lib/code-window-close.test.ts` exercises the real installed Tauri SDK's
close listener against that capability. Mirror and panel tests cover close
notifications and embedding emission before close; `uiStore.test.ts` covers
placement rehydration and main-only writes. Native capability changes require
relaunching the Tauri app for manual verification.

### Store: `useCodeWindowStore`

**Location:** `src/shared/stores/codeWindowStore.ts`

Key responsibilities:

- Load/save `code-window.json` via Tauri commands
- Manage button CRUD (add, update, delete, duplicate)
- Build keyboard shortcut mapping (`mapShortcuts()`)
- Track edit/use mode and pending annotation state

### Shortcut Mapping

`mapShortcuts()` builds a `Record<string, CodeButton>` from all buttons with a `shortcut` field. It's called automatically after any layout mutation (load, add, update, delete, duplicate, setLayout).

Consumers:

- `useAnnotationShortcuts` hook (main window) — keyboard annotation
- `CodeWindowPanel` (code window) — button click annotation

### Files on Disk

| File                 | Format                               | Purpose                                       |
| -------------------- | ------------------------------------ | --------------------------------------------- |
| `code-window.json`   | `{ version, buttons: CodeButton[] }` | Button layout                                 |
| `coding-scheme.json` | Hierarchical JSON                    | Legacy scheme (kept for import compatibility) |

## Two Annotation Entry Points

### 1. Code Window Button Click

**Locations:** `CodeWindowPanel.tsx`, `utils/triggerCodeButton.ts`, and `hooks/useCodeWindowAuthority.ts` → `handleToggleButton`

Flow:

1. Click button → create annotation with `startFrame = currentFrame`
2. Button enters "recording" state (highlighted)
3. Click again → set `endFrame = currentFrame`, clear pending
4. If different button clicked → auto-close previous, start new

Each start and end has its own undo step. Undoing an end restores the pending button
and annotation together, keeping the open interval out of export. Redo closes it again.

### 2. Keyboard Shortcut (Main Window)

**Location:** `src/features/annotation/hooks/useAnnotationShortcuts.ts`

Flow:

1. Keydown → lookup `codeWindowStore.shortcuts[key]`
2. If found → `triggerCodeButton(button.id)`, the same call a click makes, so a
   recording started by a key can be ended by a click and the reverse, and the
   button shows it as recording either way
3. Toast notification confirms action. Independent-window shortcuts use the same main-window request route as clicks.

## Code Window Keyboard Controls

The Code Window handles `Space`, `ArrowLeft`, `ArrowRight` keyboard events to control the main window's video playback via cross-window events.

See [Cross-Window Sync](./cross-window-sync.md) for event details.

In Edit mode with items selected, the arrow keys nudge the selection as one
block (`nudgeSelectedButtons`: 0.25%, Shift 1%, stopping at the canvas edge)
instead of stepping frames.

Layout Edit mode owns Delete/Backspace and layout Undo/Redo, including when a
timeline label is still selected. Annotation delete, frame-edit and tag
shortcuts check the current mode and pause until Use mode resumes. Inputs,
editable text, open dialogs and the command palette retain keyboard ownership.
See [Keyboard Shortcuts](./keyboard-shortcuts.md#what-the-keys-do-in-each-mode).

## Import from Coding Scheme

`ImportSchemeDialog` (in the annotation details panel) reads a JSON file. A
file with a `buttons` array is a `CodeWindowLayout`: it is applied with
`codeWindowStore.setLayout()`, which rebuilds the keyboard mapping, and saved
as `code-window.json`.

## Qualifier buttons

A qualifier button (`buttonType: "qualifier"`) attaches a qualifier — a text
with an optional group, Sportscode's label — to an annotation instead of
recording one. Its `label` is the qualifier text and `qualifierGroup` names
the group. Whether a group is single or multiple choice is a setting of the
group, not of a button: `CodeWindowLayout.qualifierGroups` lists the
single-choice groups (`{ name, single: true }`), set from the properties panel
with `setQualifierGroupSingle` (one layout undo step) and pruned on save to the
groups a qualifier button still uses. Adding a qualifier of a single-choice
group removes the annotation's other qualifiers of that group; groups not
listed, and qualifiers without a group, are multiple choice
(`isSingleGroup`). `codeButtonTag` returns null for a qualifier button, so it
never
records, never takes part in retagging, Timeline grouping or Sunburst colors,
and its category and subcategory are unused (hidden in the properties panel).
The layout save checks its text and group for both export separators, `;` and
`|`.

`triggerButton` is the one entry for clicks, shortcuts and the independent
window's `tag` requests: qualifier buttons go to `triggerQualifierButton`,
every other button to `triggerCodeButton`. Both share one queue, so a
qualifier pressed right after a code button reaches the annotation it starts.
The target is, in order, the annotation being recorded, the one selected on
the Timeline, and `lastRecordedAnnotationId` — the one a code button last
started or ended since the project was opened. A press adds the qualifier, or
removes it when the target has it; without a target it changes nothing and a
toast says so. Edit mode and a retag session make the press a no-op.

The main window keeps `codeWindowStore.targetQualifiers` — the target's
qualifiers — current from the annotation and code window stores, and sends it
in the Code Window snapshot; the independent window mirrors it. Both light a
qualifier button while the target has its qualifier. Changes go through
`annotationStore.setQualifiers` and the `set_annotation_qualifiers` command,
which compares the stored list before writing; each change is one undo step.
The details panel's `QualifierEditor` shows the selected annotation's
qualifiers one line per group, ungrouped last. Each applied qualifier has a
remove button and the color of its qualifier button, if any. The Code Window's
qualifier buttons the annotation lacks appear as dashed chips in their group's
line and apply as the button would (`toggledQualifiers`). A single-choice
group is marked as such, and a typed qualifier of it replaces the group's
value (`addedQualifier`). Other qualifiers are typed in an add form that keeps the
group for the next entry. One change is in flight at a time, since a second
one would be compared against a stale list.

### Linked codes

A qualifier button, or a text header such as the one naming its group, can be
linked to codes (`linkedCodes`): it then shows only for them, by one rule
(`isButtonShown` in `utils/linkedQualifiers.ts`); a button without links
always shows, and code buttons never hide.

- **Use mode**: a linked button shows while the category, subcategory or label
  of the qualifier target (above) equals one of its links, and hides without a
  target. `triggerQualifierButton` applies the same rule, so the shortcut of a
  hidden button changes nothing and says nothing.
- **Edit mode**: a linked button shows while it is selected, or while a
  selected code button's category, subcategory or label equals one of its
  links: selecting a code shows its qualifiers to edit.
- **Details panel**: `QualifierEditor` offers a linked button only for an
  annotation that has one of its codes.

The main window keeps the target's codes in `codeWindowStore.targetCodes`
beside `targetQualifiers` (`refreshQualifierTarget`) and sends them in the
snapshot, so the independent window shows the same buttons. The properties
panel edits the links of selected qualifier buttons and text headers: chips
that remove one, and an input that offers the layout's codes and adds one on
Enter, either a single undo step across the selection. The layout save checks
each link as code text (`validate_tag_text`); a layout without links shows
everything, as before.

## Teams

An annotation's team is its side, `home`, `away` or none (`Annotation.team`,
see [tracking-data.md](./tracking-data.md#an-annotations-team-is-three-state-too)).
Three things set it, and the Timeline, the statistics, the analysis dialogs and
the exports read it.

- **A tag button's team.** A tag button may fix a team (`CodeButton.team`,
  the properties panel's Team row): every annotation it records has that team,
  and the button carries a dot of the team's color. Without one it records no
  team. Replacing an annotation's tag with a button that fixes a team gives it
  that team; a button without one keeps the annotation's
  (`annotationRetagStore`'s `draftTeam`).
- **Team buttons.** A team button (`buttonType: "team"`, `team` its side) sets
  a team instead of recording: **Add Team Buttons** adds a Home and an Away
  one (`handleAddTeamButtons`). `triggerButton` sends it to
  `triggerTeamButton`, which works as a qualifier button does: the same queue
  and target, the same [links](#linked-codes), no-op in Edit mode and during a
  retag session. A press gives the target the button's team, or clears it
  when the target has that team already (`toggledTeam`). The main window keeps
  the target's team in `codeWindowStore.targetTeam` and sends it in the
  snapshot, so both windows light the button of the target's team. Its
  `category` is unused, and `codeButtonTag` returns null for it.
- **The details panel.** `TeamSelect` sets the selected annotation's team,
  none included.

Each change goes through `annotationStore.setTeam` and the
`set_annotation_team` command, which writes only while the stored team is
still the one expected, and is one undo step. The interface names a side by
the active dataset's team name, `Home (Ajax)`, or plainly Home and Away
without one (`teamLabel`); the layout and the annotations hold only the side.

## Imported FIFA annotations

Annotations of coder `FIFA` come from FIFA's coded timeline, imported with
FIFA's data from the Pitch panel
([provider-data.md](./provider-data.md#fifa-coded-timelines)). They
have the shape a FIFA template's button records — the same category,
subcategory and label — with their row's side as their team and their kind as
their scheme (`FIFA-phase-v2`, `FIFA-event-v2`, `FIFA-player-v2`;
`fifaKindOf`). FIFA's labels and attributes are their qualifiers. So a
template's links and tag replacement treat an imported annotation as one its
buttons recorded. The Timeline shows them by kind of row (see
[Timeline hierarchy consumption](#timeline-hierarchy-consumption)). Importing
the files again replaces them, those of the first format
(`FIFA-timeline-v1`) included; annotations of other coders stay. Exports and
the reliability tools read every annotation of the project, whatever its
coder.

## Button Positioning

Buttons use **percentage-based positioning** (`x`, `y`, `width`, `height` as 0–100 percentages) for resolution independence. The Code Window can be resized and buttons maintain relative positions.

## Cross-Window Sync

When the Code Window modifies the layout:

1. Auto-save triggers after 1s debounce
2. `emitLayoutChanged({ projectDir })` notifies the main window
3. Main window calls `codeWindowStore.loadLayout()` → `mapShortcuts()` to update shortcuts

## Default Layouts & Templates

The Edit-mode **Template** menu replaces the layout with one of the schemes
below, as one undo step. In every project it also offers three templates of
FIFA's scheme (`fifaLayouts.ts`). When the menu opens it reads the project's
FIFA annotations, the match's players who appeared — the active dataset's
players with tracking samples (`loadActiveProviderAnalysisData`,
`loadTrackedPlayers`, `fifaMatchPlayers`) — and the goalkeepers it names
(`loadTrackedGoalkeepers`), since the independent window holds none of them. Without FIFA annotations of a kind, the qualifiers are FIFA's
as a delivery's coded timelines give them (`FIFA_QUALIFIERS` in
`fifaBuiltins.ts`), the same on every machine:

- **FIFA phases**: the ten phases in two columns, `In Possession` and
  `Out of Possession`, each beside the qualifier groups FIFA gave it (a group
  goes with the phase it occurs on most); a phase button records the
  possession as category and the phase as subcategory, with an empty label as
  the subcategory repeats it (`codeButtonTag`), as the import files them.
  Below the taller column, a Team header and a Home and an Away team button;
- **FIFA events**: each event type once: the fourteen FIFA's timelines name
  (`FIFA_EVENT_TYPES` in `fifaBuiltins.ts`), and any other event type of the
  project's FIFA annotations. An event button records its name as category
  and label. A Team header and a Home and an Away team button follow them;
- **FIFA players**: the match's players who appeared, each team's by shirt
  number under the team's name; a player button records the team's name as
  category, the number and name as subcategory, and the team's side as its
  team. Without a dataset, `home1` … `home12` and `away1` … `away12`, which
  record their own name as category and label, and their side.

Below them are qualifier buttons for the qualifiers FIFA gave that kind of
row, one header per group; for players only the labels' groups, recognised
as the groups an annotation's qualifiers open with (the import writes each
label before its attributes), since FIFA's player attributes would need some
two hundred buttons. Groups and their headers carry [linked codes](#linked-codes):

- **Events**: each event type's groups — the project's FIFA annotations of the
  type, or else `FIFA_QUALIFIERS.event`, FIFA's per event type — are linked to
  the type, which an imported FIFA event's category also is; a group of two
  event types has buttons of its own for each. All event types share one area
  below the event buttons, a column of groups at eight values a row, so only
  the target's show. The groups naming a player (`FIFA_PLAYER_GROUPS`:
  `ASSIST - PLAYER`, `ATTEMPT AT GOAL - ASSIST PLAYER`,
  `ATTEMPT AT GOAL - PLAYER`, `GOALSCORER`) hold the match's players, each
  team on rows of its own, home first: a full match's are 9.59% × 6% of the
  canvas. A name FIFA's annotations already hold keeps FIFA's spelling, which
  differs from the roster's in case and accents only, so that those
  annotations light their buttons. Without a dataset these groups hold what
  the FIFA annotations give, or are left out.
- **Players**: with the goalkeepers known, the keepers' label groups
  (`FIFA_GOALKEEPER_GROUPS`, the groups only keepers' rows hold) are linked to
  the keepers' buttons (`1 Name`), the subcategory an imported keeper's
  annotation shares, and laid out below the others, which always show. Without them, all groups always show. A generated template's `version` is `fifa-<kind>`
  (`isFifaLayout`). Before the first FIFA template replaces a layout of the
  user's own, `save_code_window_backup` keeps that layout in
  `code-window.backup.json`; switching between FIFA templates keeps it, and
  **Restore my layout** (`load_code_window_backup`) brings it back.

The application supports loading default schemes when a project does not have a customized button layout. These schemes are defined in the frontend:

- **Tactical Phase Layout** (`src/features/codewindow/tacticalPhasesLayout.ts`): Exports the `TACTICAL_PHASES_LAYOUT` constant, a 3-level football layout (Core Phase $\rightarrow$ Subphase $\rightarrow$ Formation) of 122 buttons taken from the Game4 project's Code Window: four columns (Attacking, Defensive Transition, Defending, Offensive Transition), each subphase a text header over its formations in numeric order with Other and Unclear last (Progression's twelve places hold eleven formations and Other, without Unclear). Counterpressing and Delay & Recovery belong to **Defensive Transition**; Counterattack and Delayed Attack belong to **Offensive Transition**, for both text headers and formation tags. Every formation it holds has a template in `FORMATION_TEMPLATES` (`formation.ts`), so formation detection can return any of them.
- **Event Template** (`src/features/codewindow/defaultLayout.ts`): Exports the `DEFAULT_CODE_WINDOW_LAYOUT` constant, eleven general match events (e.g. Short Pass, Dribble, Tackle, Corner Kick) with bound shortcuts, each filed under a phase as category and subcategory (`In Possession` / `Build Up`, possession spelled as FIFA spells it), so the Timeline offers Category/Subcategory grouping for it. Annotations recorded before the spelling changed keep `In-Possession`; nothing migrates them.

These templates are managed by the template dropdown in `CodeWindowPanel.tsx` and can be selected to overwrite the current button configuration.

## Timeline tag replacement

`annotationRetagStore` owns a transient project/annotation session shared by the
Timeline and Code Window. The toolbar icon immediately before ZoomOut starts the
session; clicks or tag shortcuts choose the last draft. The same icon or plain Enter commits, including in the standalone window.
Esc cancels. Details and track grouping consume committed annotations throughout
preview. The first release accepts one annotation with a non-null end frame in
Use mode. Recording pending and playback frame state stay untouched by draft
selection. The target cannot be dragged, resized, or exchanged for another
selection until the session ends.

`TimelineRetagControl` is hidden when neither a label nor a replacement session
is selected; an ineligible selected label leaves the action disabled with a
reason. The overlap toggle is a sibling rendered immediately after it, before
the zoom controls, and is hidden while the project has no annotations.
`TimelineRetagStatus` shows the hint, draft or error to the left of the filter
icon, so the toolbar icons stay in place.

Overlap detection reads committed annotations passing the FIFA and team
filters and the Timeline filter across all rows, and compares them within one source
(`detectSourceOverlaps`): one coder and one team (`overlapSource`), an
annotation without a team its coder's own source. Two coders, or two teams,
coding the same moment is not an overlap to review. Each range carries its source, which also keys its marker,
and lists participants of that source only; the list names each one's row as
the Timeline shows it (`rowOf`). Retagging changes
the participant paths and row reveal targets after saving, but cannot create or
remove a temporal overlap because it preserves frame boundaries. Its participant
list must honor the same selection lock as clicking a timeline clip. See [UI Patterns](./ui-patterns.md#overlaps) for the
markers.

Recording mutations return the created/updated annotation or `null` on failure;
deletion returns a success boolean. Callers use these results to advance pending,
and Undo commands throw on failure so the history stays available for retry.

`annotationTag.ts` maps legacy Tag buttons, normalizes subcategory-equivalent
labels (including Delay/Recovery), excludes text headers, and matches all three
tag fields for timeline colors. Empty labels display their subcategory/category.

`retag_annotation` compares the complete expected tag in a SQLite transaction,
then updates only category/subcategory/label/updatedAt. Null subcategory clears
SQL NULL. A changed transaction emits `cross:annotation-changed`; drafts emit only
UI snapshots. The annotation store creates one Undo step using the database's
before/after tag values. Neither Undo nor Redo resolves a button from a layout.
CAS failures leave history untouched. Project epochs fence late IPC responses,
including closing and reopening the same project. Ordered annotation reads retry
when a mutation finishes during the read instead of replacing newer cache data.

Replacement failures retain the draft and do not add an Undo step. The store
maps structured command errors and rejected IPC calls to localized feedback,
with the technical cause in the logger. A conflict or missing label prompts
cancel/reselection; retryable failures allow another save attempt.

The independent window never calls annotation persistence for tag triggers.
`codeWindowAuthority` routes every request in the main window, choosing a draft
or serializing recording toggles. Mode revisions fence enter/save/cancel/project
boundaries; snapshot sequences order candidate and pending highlights. Request
IDs deduplicate delivery. Snapshot/ready acknowledgement is required before tag
requests, and unavailable connections retain a retry entry rather than falling
back to local creation. Authority start timestamps reject a previous main
window's snapshots after reconnect.
