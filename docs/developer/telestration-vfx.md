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
  store/      vfxStore (effects) + vfxToolStore (active tool / overlays)
  components/ VideoOverlay, VfxTimeline, property popovers
```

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

- `dims` — canvas size + DPR.
- `currentMs` — playback position; drives keyframe interpolation and per-effect
  visibility gating.
- `animationMs` — the **visual-animation clock**: source time during live
  playback, wall time while paused/held, presentation time during export. Use
  this (not `currentMs`) for looping effects like shine so they animate
  consistently on every surface.
- `video` — the live `<video>` (may be a low-res proxy; can be `null`).
- `source` — the clip's **source** resolution, i.e. the pixel space the
  calibration homography lives in. Homography-based drawers (shape tools, Lob arrow,
  distance) **must** use `sourceDims(dctx)`, never `video.videoWidth`, or they
  misproject when a lower-res proxy is playing.
- `calibration` — per-clip `FieldCalibration` (homography pair) when present.
- `detections` — tracked detections for the current frame; effects anchored to a
  `trackId` look up feet here.
- `reveal` — transient progressive draw-in fraction `[0,1]` for effects on
  their hidden→visible edge (`drawers/reveal.ts`, currently 450 ms). Vision Cone
  fans apex→far edge; Terrain Line grows A→B before its veil expands along the
  final geometry's stable normal. These are authoring/review cues, not persisted
  timeline animation: export supplies `reveal = 1` and paints the complete
  static effect immediately.

## Categories and the preset library

`VfxToolCategory = 'basic' | 'common' | 'tactics'`. Each descriptor owns its
`category`; `telestration/components/RightPanel.tsx` groups by it. Current
mapping:

| Category  | Effects                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------ |
| `basic`   | Arrow, Lob arrow (arc3d), Free form                                                                          |
| `common`  | Halo, Spotlight, Linked rings, Magnifier                                                                     |
| `tactics` | Zone, Formation area, Man-marking, Move player, Vision cone, Terrain line, Text, Timer — in this exact order |

Most tiles are **auto-derived** from `TOOLS` by category. Exceptions in
`telestration/components/RightPanel.tsx`:

- **Halo / Spotlight** are two looks (`variant: 'ring' | 'beam'`) of the one
  `spotlight` tool, so they get explicit `SPOTLIGHT_PRESETS` tiles.
- Effects with a custom settings popover — `arrow`, `arc3d`, `freeForm`,
  `text`, `timer`, and the four shape-oriented Tactics tools — render bespoke
  property-popover tiles instead of the plain auto tile. The complete Tactics
  section is excluded from auto derivation and rendered from one explicit list
  so custom and plain tiles keep the product-defined order.
- Text and Timer independently remember colour plus the shared 20 / 28 / 36 px
  Small / Medium / Large presets. Terrain Line exposes colour only and creates
  new lines at the thin 2 px width; the persisted effect width remains readable
  for old projects.
- Arrow/Dribble, Lob, Terrain Line and Vision Cone share the compact circular
  adjustment-handle renderer. Vision Cone exposes all three persisted vertices
  through a nearest-point hit test with a larger invisible grab radius.
- Zone is the sole arbitrary area tool. Fill, border and forced clockwise-shine
  colours are independent, while Zone and Formation Area persist only their
  base colour and always derive a 40% fill at render time. The removed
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
  and use the standard confirm/follow/duration/delete row; follow promotes both
  saved track ids to dynamic anchors, while disabling it snapshots the current
  feet into a hold. Missing `tracking` stays dynamic for old-project
  compatibility.
- Zone, Linked Rings, Formation Area and an in-progress Man Marking selection
  share the same top-centre Enter/Escape completion hint after the first point
  or player is chosen.
- `VfxTimeline` nests its ruler, marker lane and playhead after one shared 6 px
  leading gutter. Previous/next marker controls share the sorted blue-dot times,
  use 28 px targets with 16 px dot-arrow icons, preserve zoom and adjust only
  the horizontal scroller when revealing an off-screen target. Its header
  exposes only the implemented Objects and AI Tracking modes; the retired
  Keying and Appearance placeholders are absent. The right panel likewise does
  not expose an unimplemented Masking section.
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

- `useAutoTrackingPipeline` runs AI tracking on demand (the effect's tracking
  button), reporting frame progress; pitch-projected effects require calibration
  first.
- `lib/trackFollow.ts` resolves a bound player's feet at an arbitrary source
  timestamp: adjacent `DetectionFrame`s interpolate, and a missing track **holds
  its last position and fades** over `TRACK_FOLLOW_GRACE_MS` (500 ms) instead of
  flickering. `resolveTrackFollowAnchor` returns `{ feet, opacity }`.

## Persistence and schema

Effects are validated and serialized through `lib/effectSchema.ts` and stored
per clip by `hooks/useVfxPersistence.ts`. The schema is the trust boundary for
loaded projects — e.g. Move Player's embedded cutout is validated as PNG-only so
a persisted asset can't smuggle remote or SVG content. Source milliseconds are
canonical for every persisted time field; presentation time is always derived,
never stored (see [Telestration Holds]).

## Where to look

| Concern                     | File(s)                                                                   |
| --------------------------- | ------------------------------------------------------------------------- |
| Effect union + kinds        | `vfx/types.ts`                                                            |
| Tool descriptors + registry | `vfx/tools/` (`index.ts`, `types.ts`)                                     |
| Drawers + `DrawContext`     | `vfx/drawers/` (`types.ts`)                                               |
| Categories / preset library | `telestration/components/RightPanel.tsx`                                  |
| Persistence + validation    | `vfx/lib/effectSchema.ts`, `vfx/hooks/useVfxPersistence.ts`               |
| Player follow               | `vfx/lib/trackFollow.ts`, `telestration/hooks/useAutoTrackingPipeline.ts` |
| Arrow styling / shine       | `vfx/lib/arrowStyle.ts`, `drawers/drawShine.ts`                           |
| Move Player cutout          | `vfx/lib/playerCutout.ts`, `drawers/drawMovePlayer.ts`                    |
| Freeze holds / presentation | [Telestration Holds](./telestration-holds.md)                             |

[Telestration Holds]: ./telestration-holds.md
