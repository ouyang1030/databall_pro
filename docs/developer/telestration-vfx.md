# Telestration VFX Effect System

How user-drawn telestration effects are defined, drawn, persisted, and made to
follow players. For the freeze-frame / presentation-time model (holds, Timer,
Move Player statics, burn-in) see [Telestration Holds](./telestration-holds.md).

Everything lives under `src/features/vfx/`:

```
vfx/
  tools/      one descriptor per effect kind + the TOOLS registry
  drawers/    canvas paint functions (EffectDrawer + layer drawers)
  lib/        pure helpers (schema, tracking, arrow style, cutout, time…)
  components/ VideoOverlay, VfxTimeline, property popovers
```

The stores live in `src/shared/stores/` because the telestration feature uses
them too: `vfxStore` (effects, holds, the selected tool, drafts, history) and
`vfxToolStore` (the detection-box and field-line display toggles).

The **preset library / toolbar** (`RightPanel.tsx`) and the on-demand tracking
hook (`useAutoTrackingPipeline.ts`) live under the sibling **telestration**
feature (`src/features/telestration/`), since they compose the VFX system into
the panel UI rather than being part of the effect engine itself.

## The descriptor pattern (one tool = one file)

Every effect kind is described by a single `VfxToolDescriptor` (`tools/types.ts`)
that bundles the four behaviours which used to be spread across parallel switch
statements:

1. **draw** — paint the effect each frame
2. **hitTest** — decide whether the Select tool clicked it
3. **drawSelection** — paint the dashed selection outline
4. **metadata** — `icon` / `i18nKey` / `category` for the toolbar

Descriptors are collected in `tools/index.ts`:

```ts
export const TOOLS: VfxToolRegistry = { arrow: arrowTool, timer: timerTool, … }
export function toolFor<E extends VfxEffect>(effect: E): VfxToolDescriptor<E>
```

`VfxToolRegistry` is typed to require **exactly one descriptor per
`VfxEffect['kind']`** — add a new kind to `types.ts` without a paired descriptor
and `tools/index.ts` fails to compile. That compile error is the whole point:
one missing-key error instead of five silently-missed switches. Use `toolFor()`
(not `TOOLS[effect.kind]`) when iterating the union so TS keeps the kind
narrowing.

### Adding an effect

1. Add the discriminated variant to `VfxEffect` in `types.ts` and its schema in
   `lib/effectSchema.ts` (see persistence below).
2. Write the drawer under `drawers/` implementing `EffectDrawer<YourEffect>`.
3. Write `tools/yourTool.ts` exporting a `VfxToolDescriptor` (draw / hitTest /
   drawSelection / metadata) and register it in `tools/index.ts`.
4. Add the toolbar tile in `RightPanel.tsx` (or rely on the auto-derived tile —
   see the category section) and the i18n keys in `locales/*.json`.

## Drawers and `DrawContext`

`drawers/types.ts` defines two drawer families:

- **Effect drawers** — `EffectDrawer<E> = (ctx, effect, dctx) => void`. One per
  effect kind, interchangeable through the descriptor's `draw`.
- **Layer drawers** — auto-tracking overlays (debug detection boxes, etc.) that
  take per-frame tracking input rather than a `VfxEffect`, so they keep bespoke
  signatures.

`DrawContext` bundles every per-frame input a drawer might need, so the drawer
signature stays stable as new needs appear. Key fields:

- `dims` — frame size in **design units**, plus the backing-store pixels per
  unit (see [Design space](#design-space-one-size-for-preview-and-export)).
- `currentMs` — playback position; drives keyframe interpolation and per-effect
  visibility gating.
- `animationMs` — the **visual-animation clock**: source time during live
  playback, wall time while paused/held, presentation time during export. Use
  this (not `currentMs`) for looping effects like shine so they animate
  consistently on every surface.
- `video` — the live `<video>` (may be a low-res proxy; can be `null`).
- `sourceFrame` — the picture under the overlay, for what reads its pixels: the
  Magnifier and the outlines of players. The preview's own video, or the frame an
  export fetched. Its `id` changes with every new picture.
- `source` — the clip's **source** resolution, i.e. the pixel space the
  calibration homography lives in. Homography-based drawers (shape tools, Lob arrow,
  distance) **must** use `sourceDims(dctx)`, never `video.videoWidth`, or they
  misproject when a lower-res proxy is playing.
- `calibration` — per-clip `FieldCalibration` (homography pair) when present.
- `detections` — tracked detections for the current frame; effects anchored to a
  `trackId` look up feet here. The tracker samples every second frame or fewer,
  so `getFrameAt` moves the boxes on towards the next sample
  (`lib/detectionInterpolation.ts`), as the follow anchors already were.
- `trackTrailAt` — resolves a bounded past trajectory for a followed Spotlight
  into current-canvas pixels. The panel owns sampling and calibration history;
  the drawer only paints the returned segments.
- `plates` — this frame's player tags with their players and places, resolved
  before the effects are drawn (see
  [Player tags](#player-tags-players-from-the-match-data)).
- `aboveOccluders` — queue for what a ground effect paints above the players,
  used through `paintAboveOccluders` (see
  [Layers](#layers-ground-players-labels-floating)).
- `reveal` — transient progressive draw-in fraction `[0,1]` for effects on
  their hidden→visible edge (`drawers/reveal.ts`, currently 450 ms). Vision Cone
  fans apex→far edge; Terrain Line grows A→B before its veil expands along the
  final geometry's stable normal. These are authoring/review cues, not persisted
  timeline animation: for an effect that declares no `enter`, export supplies
  `reveal = 1` and paints the complete static effect immediately. An explicit
  `enter` drives `reveal` from the presentation clock in export as well (see
  [Telestration Holds](./telestration-holds.md#entrance-animations-the-third-clock-consumer)).

### Design space: one size for preview and export

Stored widths and font sizes, and every pixel constant in a drawer, are **design
units**: pixels of a 960 × 540 reference frame. `designSpace(canvas)`
(`lib/designSpace.ts`) gives the scale from there to the canvas, and `drawFrame`
scales the context once. A 24-unit text therefore covers the same share of the
picture in a small editor window, a 1080p export and a 4K export. Drawing in
canvas pixels instead made everything half as large in a 1080p export as in the
preview it was designed in, and a quarter in 4K.

- Shadows are the exception: `shadowBlur` and `shadowOffsetX`/`Y` ignore the context
  transform. Set them with `setShadow(ctx, dims, …)` (`drawers/shadow.ts`),
  never directly. Chromium draws each one on a layer of the whole canvas unless a
  clip bounds it, so clip shapes that come in numbers (`drawShineMarker`).
- Editor controls (calibration handles, selection outlines, lock dots) are not
  exported and keep their size on screen: the panel paints them in canvas pixels
  through `inCanvasPixels`.
- `hitTestEffects` takes canvas pixels and converts, so descriptors' `hitTest`
  gets the same `dims` as `draw`.

### On the pitch: `groundMs`

A drawing keeps its spot of the pitch while the camera moves
(`lib/groundLock.ts`). It stores its positions on the picture, as ever, and in
`groundMs` the time of the frame they lie on. For another frame each position
goes through the calibration of its own frame onto the pitch and through that of
the frame on screen back onto the picture. So on its own frame a drawing is
exactly where it was put, correcting the calibration needs no migration, and a
clip without a calibration shows every drawing where it was drawn.

- `GROUND_LOCK` says which kinds are locked when they are drawn, which only on
  request (Text) and which never. **Lock to pitch** in the properties sets and
  clears `groundMs`; either way the drawing stays where it is on that frame.
- `placeOnFrame` (`lib/drawnGeometry.ts`) resolves a drawing for the frame on
  screen, a followed player first. The draw loop, hit testing, the bar and the
  handles all use it. A change to a locked drawing starts with `takeToFrame`,
  because its stored positions may belong to a frame where the camera looked
  elsewhere.
- Zones and terrain lines that older builds stored in metres (`pointsField`,
  `aField`, `bField`) are still read; moving one stores it with `groundMs`.
- Against the picture's own motion on six Ajax clips the lock is off by a
  median of 4 to 5 px within five seconds. A drawing left on the screen is off
  by 43 px after one second and 193 px after five.

### Layers: ground, players, labels, floating

`paintEffectLayers` (`drawers/effectLayers.ts`) paints a frame's effects as

1. ground effects (`GROUND_EFFECT_KINDS` in `lib/effectLayer.ts`),
2. the players and the ball, by erasing the ground effects where they stand,
3. what those ground effects belong to but must stay readable: distance and area
   labels,
4. floating effects.

A ground effect's drawer hands a label to `paintAboveOccluders`. Painted
directly, it would be erased wherever a player stands behind it.

Players are erased along their outline (`drawers/occlusion.ts`):

- `lib/videoCrops.ts` lets the GPU cut the detection boxes out of the picture
  onto one small sheet and reads that back. Reading the whole frame through a 2D
  canvas takes 14 ms at 1080p in the macOS webview, the sheet 3 ms.
- `lib/occluderMatte.ts` compares each box with the grass right around it. Where
  that says little (a crowd, a kit the colour of the grass) the outline is mixed
  with the feathered ellipse that used to stand for every player. It is mixed and
  not switched, because a player near any limit would flicker between the two.
- A picture that cannot be read at all leaves the ellipses. Nothing is read when
  no ground effect is visible, nor twice for the same picture and boxes.

## Categories and the preset library

`VfxToolCategory = 'basic' | 'common' | 'tactics'`. Each descriptor owns its
`category`; `telestration/components/RightPanel.tsx` groups by it. Current
mapping:

| Category  | Effects                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------ |
| `basic`   | Arrow, Lob arrow (arc3d), Free form                                                                          |
| `common`  | Halo, Spotlight, Magnifier, Linked rings, Player tag                                                         |
| `tactics` | Zone, Formation area, Man-marking, Move player, Vision cone, Terrain line, Text, Timer — in this exact order |

Most tiles are **auto-derived** from `TOOLS` by category. Exceptions in
`telestration/components/RightPanel.tsx`:

- **Halo / Spotlight** are two looks (`variant: 'ring' | 'beam'`) of the one
  `spotlight` tool, so they get explicit `SPOTLIGHT_PRESETS` tiles. Both tiles
  expose independent remembered ring styles, colours and Trail switches, with
  Trail disabled initially and a fixed 3 s source-time window. Ring colours
  default to red `#ef4444`; Trail colour is fixed at near-black `#27272a`.
- The ring-style selector is the first settings row for Halo, Spotlight, Linked
  Rings, Man Marking and Formation Area. Magnifier has its own remembered border
  colour instead of consuming the shared generic colour, followed by Small /
  Medium / Large zoom presets mapped to 1.5× / 2× / 3×. All shared colour rows
  show the chosen swatch with the same sky-blue outer ring.
- Effects with a custom settings popover — `arrow`, `arc3d`, `freeForm`,
  `text`, `timer`, `magnifier`, `playerPlate`, and the four shape-oriented
  Tactics tools — render bespoke property-popover tiles instead of the plain
  auto tile. The complete Tactics section is excluded from auto derivation and
  rendered from one explicit list so custom and plain tiles keep the
  product-defined order.
- Text and Timer independently remember colour and size while sharing compact
  16 / 24 / 32 px Small / Medium / Large presets. Terrain Line exposes colour
  only and creates new lines at the thin 2 px width; the persisted effect width
  remains readable for old projects.
- Arrow/Dribble, Lob, Terrain Line and Vision Cone share the compact circular
  adjustment-handle renderer. Vision Cone exposes all three persisted vertices
  through a nearest-point hit test with a larger invisible grab radius.
- Zone is the sole arbitrary area tool. Its first settings row matches the
  Halo Ring Style layout: a label above two equal preview cards containing a
  polygon SVG plus the Solid / Striped name. The cards choose the existing
  solid fill or vertical alternating transparent / colour bands.
  The pattern is clipped to the currently resolved polygon, so tracked-player
  deformation, paused review and export share the same geometry. On live
  appearance, the solid or striped fill expands from the resolved polygon
  centre over the same transient 450 ms reveal used by Vision Cone; its border,
  shine and labels stay complete. Fill, border
  and forced clockwise-shine colours are independent, while Zone and Formation
  Area persist only their base colour and always derive a 40% fill at render
  time. The removed
  persisted `fill: rgba(...)` shape is intentionally rejected rather than
  migrated. Its optional calibrated labels measure all N closed perimeter edges
  through the shared animated distance-pill renderer. Each edge
  label uses the resolved polygon's screen-space winding to sit on that edge's
  outward normal; bottom-edge labels therefore sit below the edge, and
  collision layout compares measured pill rectangles, searches only ±24 px
  along the edge and caps extra outward movement at 16 px. A player hit during
  authoring snaps the draft vertex to that detection's bottom-centre feet and
  shows a ground Halo. Follow stores an index-aligned
  `pointTrackIds` array and resolves every vertex independently through
  `trackAnchorAt`, so the closed area deforms with the selected group instead
  of translating from its first point. Each clockwise edge owns one
  synchronized Shine starting at its origin vertex. Optional `showArea`
  projects the resolved polygon into current-frame field metres, rejects
  degenerate/self-intersecting geometry, and paints a rounded integer `m²`
  value at a guaranteed interior point using the shared shining metric pill.
- Metric pills use their original 1× size for static effects and 0.85× whenever
  Zone, Linked Rings, Formation Area or Man Marking has an active player
  binding. The same scale feeds font measurement, collision layout and drawing.
- A selected player-bound effect draws editor-only foot-lock dots while the
  authoring video is paused, resolved by the same exact-time, grace-aware
  anchors as the effect. Successful follow starts playback, which removes the
  dots on the next frame. The export path never draws these affordances.
- The floating check action hands back to Select and clears selection so the
  operation row closes. New Man Marking pairs persist two static foot snapshots
  and use the standard row; follow promotes both
  saved track ids to dynamic anchors, while disabling it snapshots the current
  feet into a hold. Missing `tracking` stays dynamic for old-project
  compatibility.
- The bar over a selected drawing changes that drawing only: its look
  (`EffectProperties`, one `case` per kind), when it shows (`EffectTime`) and its
  entrance. The settings in the right panel are those of the tool, for what is
  drawn next. Both use the rows in `components/lookControls.tsx`. The settings
  open beside the bar, so the drawing stays in view, and do not move with it.
- Zone, Linked Rings, Formation Area and an in-progress Man Marking selection
  share the same top-centre Enter/Escape completion hint after the first point
  or player is chosen.
- `VfxTimeline` nests its ruler, marker lane and playhead after one shared 6 px
  leading gutter. Previous/next marker controls share the sorted blue-dot times,
  use 28 px targets with 16 px dot-arrow icons, preserve zoom and adjust only
  the horizontal scroller when revealing an off-screen target. Its header
  exposes only the implemented Objects and AI Tracking modes; the retired
  Keying and Appearance placeholders are absent. The right panel likewise does
  not expose an unimplemented Masking section. The playback-bar step buttons
  and timeline ArrowLeft/ArrowRight shortcuts share `adjacentFrameTime`: they
  move exactly one neighboring indexed PTS (or one FPS-derived frame when no
  PTS list exists). There is no separate quarter-second stepping path.
- Header Clear removes the current cut's complete effects/holds collection; its
  confirmation copy deliberately says “all effects in this cut”, not “this
  frame”.
- `arrow3d` (the old carpet arrow) is **retired** from the toolbar: legacy
  persisted effects still render and select through `TOOLS`, but no new ones can
  be created.

Linked Rings, Formation Area and Man-marking persist an optional
`showDistance` flag. Their drawers resolve every player-bound endpoint through
`DrawContext.trackAnchorAt`, compute ground metres from the current calibration
and reuse the same animated dark-pill renderer as Basic arrows. Open chains
measure consecutive pairs only (N−1). During tracking grace, connector and
label opacity use the weaker endpoint; once an endpoint is unavailable the
incident geometry is hidden rather than measured against its stale stored
centre. The retired automatic Distance overlay and its temporary pinned pair had
no persisted state and require no migration.

## Player tracking (follow)

Effects can bind to a player and follow them across frames.

- `drawers/drawTrackedPlayerRing.ts` is the stable visual dispatcher for
  Spotlight, Linked Rings, Man Marking and Formation Area ground rings.
  `ringStyle` is required; the schema rejects both missing and unknown ids.
  `rise-shadow` expands a soft central shadow, raises the taller split
  front/back contour from a flattened ellipse and briefly lifts two extended
  side streaks. `radar-orbit` paints a forced-white gradient core inside a
  colour-controlled seven-segment rim. Followed radar layers rotate clockwise
  at 1.8 s/core and 3.6 s/rim using elapsed source time; static nodes remain at
  their fixed phase. `lib/trackedPlayerRing.ts` also derives the 900 ms entrance
  from `currentMs - startMs`, so playback, paused review, seeking and burn-in
  export reconstruct the same frame. The ring is a circle of `radiusM` on the
  pitch: `groundRing` (`drawers/groundRing.ts`) projects its width and height
  separately, because from a stand a metre across the picture is much longer than
  a metre into it. Stroke widths, streaks and the beam follow the ring's `size`,
  which does not flatten. Man Marking uses 0.9 m, and the player's box only on a
  clip without a calibration.
- Static Halo, Spotlight, Linked Rings, Formation Area and Man Marking reuse
  that 900 ms entrance. Ordinary playback derives it from `startMs`; paused
  creation or marker seeks use the live hidden→visible wall clock, and burn-in
  uses presentation elapsed time so the animation completes while a freeze
  hold's source frame remains frozen. A chain computes one shared entrance for
  all nodes, while static radar layers keep a fixed rotation phase after
  revealing. Formation Area separately expands its resolved fill from the
  polygon centre over 450 ms beneath its 900 ms rings.
- Static Halo / Spotlight placement and every Linked Rings / Formation Area
  node snap a click inside any visible player bbox to that detection's
  bottom-centre feet without storing a track binding. Man Marking already
  captures both selected players at the same foot anchors. Empty-grass clicks
  remain at the pointer position, and Follow stays an explicit later action.
- Man Marking always overlays a white additive Shine on its unframed
  blue-to-red role gradient. The shared 2.8 s Shine clock travels strictly from the
  first-picked blue defender to the second-picked red attacker in live
  playback, paused review and export. Selected Linked Rings / Formation Area
  nodes reuse the compact 4 px circular adjustment handle instead of the former
  10 px square, while retaining the unchanged forgiving hit radius.
- Halo, Spotlight, Linked Rings and Formation Area each remember a separate
  base colour. Halo and Spotlight store per-variant defaults despite sharing
  the `spotlight` effect kind. The colour drives ring contour/shadow tint,
  Spotlight beam, chain connectors and Formation Area fill; the fixed
  near-black Trail is deliberately independent. Radar Core never consumes this
  colour and remains white; Man Marking keeps its blue defender / red attacker
  role colours.
- `drawers/drawSpotlightBeam.ts` owns the Spotlight-only triangular column.
  It reuses the ring's deterministic 900 ms entrance: its fixed
  overhead apex grows downward and widens to the ring diameter, with a soft
  moving colour front that fades once it reaches the player's feet. Halo omits
  the beam, while tracked and static Spotlight share the same generation.
- `useAutoTrackingPipeline` runs AI tracking on demand (the effect's tracking
  button), reporting frame progress; pitch-projected effects require calibration
  first. Live frames and lifecycle events carry project, selected-video and job
  identity. The detection buffer accepts only the exact active job, so switching
  clips or cancelling/restarting a run cannot inject stale boxes into the new
  clip. Tracking status in the right panel follows the same selected-clip
  scope; a different clip's active job is reported as busy rather than reused.
- `lib/trackFollow.ts` resolves a bound player's feet at an arbitrary source
  timestamp: adjacent `DetectionFrame`s interpolate, and a missing track **holds
  its last position and fades** over `TRACK_FOLLOW_GRACE_MS` (500 ms) instead of
  flickering. `resolveTrackFollowAnchor` returns `{ feet, opacity }`.
- A Halo / Spotlight can persist an optional `trail` configuration. Its actual
  points are never stored: `useDetectionFrames.getTrackTrailAt` binary-searches
  the existing frame buffer for the previous 3 s and caps the result at 64
  samples. `lib/spotlightTrail.ts` splits gaps longer than the follow grace
  window and, when moving-camera calibration exists, projects each historical
  foot point into pitch space at its own timestamp before reprojecting it
  through the current frame. Seeking, paused review and burn-in export therefore
  rebuild the same path from source time without stale accumulated canvas state.

### Player tags: players from the match data

A Player tag (`playerPlate`) names a player and shows the current speed. An AI
track cannot do that: it says where a player is in the picture, not which player
it is, and it changes players when two of them cross. So a tag stores the team
and player id of the match's tracking data, with number and name as the roster
had them when it was made. It shows the last name only. Position and speed are
looked up on every frame and never stored.

- `lib/playerMatch.ts` ties the match data to a clip. It looks for the start
  (up to 2 s around the project's sync) and the direction (either end, either
  side) that put the players under the detection boxes, and declines when none
  clearly does. Every player then has a series of own boxes. In between, and
  while a player is hidden, the data carries the player on, moved by what the
  calibration gets wrong for the players around.
- `lib/clipTime.ts` reads a clip's place in the match from its file name. A
  trimmed or renamed clip has none, so its players stay unknown.
- `hooks/usePlayerMatch.ts` reads and matches a minute at a time, only when a tag
  or the tool asks. A failed minute is tried again on a click, never by drawing.
  A new calibration or a finished tracking run starts over.
- `placePlates` (`lib/playerPlate.ts`) places the tags of a frame together:
  above the player, clear of the other tags and of every tagged player, or under
  the feet where the frame ends too soon. It does so for the moments around the
  frame as well and draws the mean, so that a tag slides out of the way instead
  of jumping.

The editor listens for [saved timing and dataset changes](./cross-window-sync.md#player-matching)
for its project. A change discards pending matches, redraws paused tags and
cancels any ongoing burn-in export that includes player tags.

## Persistence and schema

Effects are validated and serialized through `lib/effectSchema.ts` and stored
per clip by `hooks/useVfxPersistence.ts`. The schema is the trust boundary for
loaded projects — e.g. Move Player's embedded cutout is validated as PNG-only so
a persisted asset can't smuggle remote or SVG content. Source milliseconds are
canonical for every persisted time field; presentation time is always derived,
never stored (see [Telestration Holds]). Pending debounced updates are retained
by effect id and flushed with their original clip identity on unmount or clip
switch, so navigation cannot redirect or drop the last edit. Telestration-window
close is a stronger persistence boundary: writes are serialized per clip, and
`closeFlushGuard` prevents the Tauri close request, awaits pending and already
in-flight saves, deletes, clears and hold writes (including old-clip writes),
then waits for active export cancellation and flushes any edits made during
cancellation. A failed operation stays associated with the original project,
clip and item until a retry or a newer edit succeeds. Closing with unsaved
changes requires explicit discard. The guard then destroys the webview directly.
The window capability explicitly grants
destroy; this avoids re-entering `CloseRequested` through a second `close()`
call. Native process shutdown runs from the main window's `Destroyed` event, so
Windows/Linux cannot exit ahead of the frontend flush.

The optional `groundMs` field identifies the source frame used to lock a drawing
to the pitch. It accepts finite, nonnegative milliseconds including zero and
fractions. Absence preserves drawings made without a lock. A `playerPlate`
stores provider `teamId` and `playerId`, nullable `number` and `name` strings,
a `color` and a boolean `showSpeed`. An AI `trackId` invalidates the plate.
The editor resolves positions and speeds during playback.

New rows store `{ version: 1, effect }`. The parser also reads the bare
records v0.2.0 — a published release — wrote before the envelope existed,
through the same per-kind validation; an unknown envelope version is rejected
rather than guessed. It enforces non-empty IDs, finite ordered time ranges,
positions within one frame-width of the frame (an effect dragged past the edge
by a build that did not clamp drags still loads), valid integer track IDs,
sorted keyframes and per-kind numeric bounds. A row the parser cannot read is
left in the database untouched: deleting effects deletes them by ID, never the
whole clip, so an unreadable row is never swept away with a visible one. Hydration also rejects row/payload ID or kind mismatches and
duplicate IDs. SQLite migration v22 makes identity
`PRIMARY KEY (clip_path, id)`; save and delete commands always use both fields,
so the same generated ID in two clips cannot overwrite or delete its sibling.

`clip_path` holds the clip's _key_, not necessarily a path that can be opened.
For a clip inside the persistence root it is the path relative to that root
(`clips/a.mp4`), so effects and holds follow the project folder when it is
moved; for a clip the analyst opened from a folder outside the project it is
the absolute path, and those effects stay tied to where that clip lives. The
five commands in `commands/vfx.rs` derive the key in one place (`clip_rows`);
the webview keeps passing the clip's absolute path, and its `clipWriteKey` is
only an in-memory queue key. Rows an earlier build wrote under an absolute
path for an in-project clip are moved to the relative key when the project is
opened — see
[data-persistence.md](./data-persistence.md#paths-stored-inside-a-project).
Color fields accept only supported hex/RGB(A) syntax, and paint, typography,
zoom and calibrated-size fields have finite upper bounds.

Burn-in freezes effects, holds, source dimensions and calibration samples at
export start. Each source-time frame first awaits its bounded persisted AI
detection window, and export is disabled while the selected clip's tracking job
is still writing frames. Frames in which a visible effect reads the picture
(`pictureUse` in `lib/exportSnapshot.ts`) fetch it from the original clip. A
Magnifier needs exactly that picture and fails the export without it; player
outlines fall back to ellipses. `requestVideoFrameCallback` is registered before
seeking so WebKit cannot present the requested frame between `seeked` and rVFC
registration. The native session belongs to its originating window and is
aborted if that window is destroyed. Pictures are drawn one after the other,
encoded side by side in workers (`export/overlayEncoder.ts`) and sent in order,
one Base64 PNG per call. Native guards reject presentation timelines above six
hours or one million frames and fail fast when estimated output/intermediate
storage exceeds free space. Blocking FFmpeg preparation and pipe writes run off
the async command runtime.

Authoring drags and property edits use the store's gesture transaction:
`beginGesture` captures one immutable effects/holds snapshot, intermediate
pointer updates stay out of history, `commitGesture` appends one undo entry and
`cancelGesture` restores the snapshot. Pointer cancel, lost capture and clip
switch all take the rollback path.

Paused rendering, toolbar geometry and cache identity are kept outside the
panel in small pure helpers. `VideoOverlay` only continues a paused rAF when
`drawFrame` reports active animation work, and draws once more when a picture
arrives after the seek that asked for it. Dynamic toolbar bounds are resolved
from the same exact-time player anchors as Canvas rather than the stored pose.
The overlay independently observes DPR media-query changes, including monitor
moves that do not resize the video. Timeline thumbnail keys include source,
millisecond frame identity, width and JPEG encoding parameters, and concurrent
identical captures share one pending decode.

### Still previews: two different questions

`lib/frameThumbnail.ts` answers two questions with one hidden `<video>` and one
cache, because they need opposite strategies.

A **drawing-dot hover** asks for one exact frame and is willing to wait for it:
`captureThumbnail` decodes that millisecond and memoises it.

A **scrub** cannot wait. The pointer sweeps continuously, so decoding the frame
under it would always arrive after the thumb had moved on. Instead a coarse
strip (`thumbnailStripTimesMs`, 24 samples placed half a step inside the clip so
neither end lands on a fade) is decoded once in the background by
`prefetchThumbnails`, and the drag renders whichever strip frame is nearest
(`nearestCachedThumbnail`). That is instant everywhere and close enough, because
what a scrub preview has to answer is "roughly where am I", not "which frame".

The background pump runs one capture at a time and hops a macrotask between
them, so a hover enqueued mid-strip reaches the shared worker element next
rather than queueing behind twenty seeks. `cancelThumbnailPrefetch` drops
outstanding work on a clip switch. A `key → {group, ms}` side index keeps cache
eviction and the nearest-frame lookup consistent without parsing cache keys.

The strip is decoded from `video.currentSrc`, so on a 4K clip it reads the
proxy rather than competing with the player for the original.

## Where to look

| Concern                     | File(s)                                                                   |
| --------------------------- | ------------------------------------------------------------------------- |
| Effect union + kinds        | `vfx/types.ts`                                                            |
| Tool descriptors + registry | `vfx/tools/` (`index.ts`, `types.ts`)                                     |
| Drawers + `DrawContext`     | `vfx/drawers/` (`types.ts`)                                               |
| Categories / preset library | `telestration/components/RightPanel.tsx`                                  |
| Persistence + validation    | `vfx/lib/effectSchema.ts`, `vfx/hooks/useVfxPersistence.ts`               |
| Player follow               | `vfx/lib/trackFollow.ts`, `telestration/hooks/useAutoTrackingPipeline.ts` |
| Player tags, who is who     | `vfx/lib/playerMatch.ts`, `vfx/lib/playerPlate.ts`                        |
| Tracked-player ring styles  | `vfx/lib/trackedPlayerRing.ts`, `vfx/drawers/drawTrackedPlayerRing.ts`    |
| Frame stepping              | `vfx/lib/frameNav.ts`                                                     |
| Close persistence boundary  | `vfx/lib/closeFlushGuard.ts`, `vfx/hooks/useVfxPersistence.ts`            |
| Export model snapshot       | `vfx/lib/exportSnapshot.ts`                                               |
| Streamed burn-in controller | `telestration/export/burnInExportController.ts`                           |
| Picture of an export frame  | `telestration/export/burnInSourceFrame.ts`                                |
| Players in front of effects | `vfx/drawers/occlusion.ts`, `vfx/lib/occluderMatte.ts`                    |
| Paused animation demand     | `vfx/lib/pausedAnimation.ts`                                              |
| Bar over a drawing          | `vfx/components/EffectActionToolbar.tsx`, `EffectProperties.tsx`          |
| Dynamic toolbar geometry    | `vfx/lib/effectToolbarGeometry.ts`                                        |
| Drawings kept on the pitch  | `vfx/lib/groundLock.ts`, `vfx/lib/drawnGeometry.ts`                       |
| Spotlight beam entrance     | `vfx/drawers/drawSpotlightBeam.ts`                                        |
| Spotlight player trails     | `vfx/lib/spotlightTrail.ts`, `vfx/drawers/drawSpotlightTrail.ts`          |
| Arrow styling / shine       | `vfx/lib/arrowStyle.ts`, `drawers/drawShine.ts`                           |
| Move Player cutout          | `vfx/lib/playerCutout.ts`, `drawers/drawMovePlayer.ts`                    |
| Freeze holds / presentation | [Telestration Holds](./telestration-holds.md)                             |

[Telestration Holds]: ./telestration-holds.md
