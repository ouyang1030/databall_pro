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
  calibration homography lives in. Homography-based drawers (Shapes, Lob arrow,
  distance) **must** use `sourceDims(dctx)`, never `video.videoWidth`, or they
  misproject when a lower-res proxy is playing.
- `calibration` — per-clip `FieldCalibration` (homography pair) when present.
- `detections` — tracked detections for the current frame; effects anchored to a
  `trackId` look up feet here.
- `reveal` — progressive draw-in fraction `[0,1]` for line-shaped effects so they
  grow tail→tip on first appearance (`drawers/reveal.ts`).

## Categories and the preset library

`VfxToolCategory = 'basic' | 'common' | 'analysis' | 'shapes'`. Each descriptor
owns its `category`; `telestration/components/RightPanel.tsx` just groups by it, so the tab layout is
derived, not hand-maintained. Current mapping:

| Category   | Effects                                                                 |
| ---------- | ----------------------------------------------------------------------- |
| `basic`    | Arrow, Lob arrow (arc3d), Free form, Timer                              |
| `common`   | Halo, Spotlight, Linked rings, Magnifier                                |
| `shapes`   | Zone, Pitch rectangle, Formation area, Vision cone, Terrain line        |
| `analysis` | Distance (overlay), Distance line, Line, Man-marking, Move player, Text |

Most tiles are **auto-derived** from `TOOLS` by category. Exceptions in
`telestration/components/RightPanel.tsx`:

- **Halo / Spotlight** are two looks (`variant: 'ring' | 'beam'`) of the one
  `spotlight` tool, so they get explicit `SPOTLIGHT_PRESETS` tiles.
- **Distance** is a store toggle on `vfxToolStore` (an `OVERLAY_PRESETS`
  entry), not an effect in `TOOLS`.
- Effects with a custom settings popover — `arrow`, `arc3d`, `freeForm`,
  `timer`, and the five `shapes` tools — are listed in
  `SINGLE_TOOL_KINDS_EXCLUDED` and rendered as bespoke property-popover tiles
  instead of the plain auto tile.
- `arrow3d` (the old carpet arrow) is **retired** from the toolbar: legacy
  persisted effects still render and select through `TOOLS`, but no new ones can
  be created.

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
