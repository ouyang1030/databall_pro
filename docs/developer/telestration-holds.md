# Telestration Freeze-Frame Holds (Presentation Timeline)

How 定格绘图 (freeze-frame inserts) work: a clip can hold a frame for N
seconds — in preview and in burn-in export — while hold-scoped effects show.
Implements P0 of `openspec/changes/telestration-scenario-ux`.

For how effects themselves are defined, drawn, and made to follow players, see
[Telestration VFX](./telestration-vfx.md).

## The two-clock model

**Source time stays canonical.** Everything persisted about an effect
(`startMs`, `endMs`, keyframes) and everything time-keyed elsewhere
(`DetectionFrame.tsMs`, calibration keyframes, the frame index) is in source
milliseconds. _Presentation time_ — source time with each hold's duration
spliced in — is a derived view that exactly two consumers interpret:

1. the preview playback controller (hold state machine), and
2. the burn-in exporter.

All mapping math lives in `src/features/vfx/lib/presentationTime.ts`
(`presToSource`, `sourceToPres`, `presentationDurationMs`,
`isEffectVisibleInPresentation`) — pure functions shared by both consumers,
so preview and export cannot drift.

The Basic **Timer** follows the same rule. It persists sorted counting
intervals as source timestamps (`TimerEffect.segments`) and derives its label
with `timerElapsedAt`. A running timer therefore receives the same frozen
`sourceMs` for every presentation frame inside a hold: the displayed value
does not advance until source playback resumes. Preview, scrubbing and burn-in
export all use this same calculation.

The Analysis **Move Player** effect is also deliberately static. Creation crops
the detected player's current bbox on the decoded video's native pixel grid,
grows an edge-connected matte through grass and painted-line colours, then feathers and de-spills the
silhouette. The detection bbox protects neutral kit and the central torso from
the background flood, preventing white shirts from being mistaken for pitch
lines. A foreground-only unsharp pass restores local detail without changing
the matte; the drawer disables a second smoothing pass so distant players keep
their real source-pixel definition. The PNG data URL is embedded with normalized
crop size/feet anchor. The drawer constructs a forced-shine Basic straight
arrow at 80% nominal width, with a compact marker and slow-fast-slow sweep, that
stops at the cutout's visible boundary and never samples a later video frame. Persisted
images decode into a small bounded cache on clip load, and burn-in export
primes that cache before its synchronous PNG-sequence draw loop. PNG-only
runtime validation prevents the embedded asset field from loading remote or
SVG content.

Looping visual effects use `DrawContext.animationMs`: source time during live
playback, wall time while paused/held, and presentation time during burn-in
export. This keeps arrow shine moving while a frame is frozen and makes the
exported animation deterministic even though the source timestamp is constant
inside a hold.

## Data model

```
HoldSegment { id, sourceMs, holdDurationMs }      // types.ts
VfxEffectBase.holdId?: string                      // hold membership
```

- `sourceMs` is snapped to a frame PTS at creation (`snapMsToFramePts`,
  frameNav.ts) so the preview seek and the export's frozen-frame extraction
  land on the same frame. Live paused visibility compares **frame identity**
  (`holdAtDisplayedFrame`) rather than a fixed millisecond tolerance: the raw
  HTML video time may sit late inside the displayed frame while the hold stores
  its leading PTS. If the asynchronous frame index arrives after an early
  drawing, later commits on that displayed frame reuse the existing hold.
- Effect visibility: `holdId` only → visible during its hold (and while
  paused on the hold's frame, for editing); `holdId` + time window →
  "hold + afterwards"; neither → legacy whole-clip/window behaviour.

## Store (vfxStore)

- `holds` is per-clip state; `addEffect(effect, { holdAtMs })` joins the
  hold at that exact frame or spawns one (`defaults.defaultHoldMs`) — effect
  and hold land in **one** history snapshot so a single ⌘Z reverts the
  gesture. `removeHold` cascades to attached effects, also one snapshot.
- History snapshots include `holds`; `setHolds` (hydration) resets history.

## Persistence

One JSON blob per clip in the `vfx_holds` table (migration v20), versioned
by `HOLDS_PAYLOAD_VERSION` in `effectSchema.ts`. Commands:
`load_vfx_holds` / `save_vfx_holds` (null payload deletes the row).
`useVfxPersistence` loads it with the effects (any effect whose hold is
missing degrades to whole-clip) and mirrors store changes back, debounced,
with a flush on unmount.

## Preview hold state machine (TelestrationPanel, inline)

Refs only, driven from the rVFC draw loop (`holdTick` once per displayed
frame): contiguous forward playback crossing a hold's `sourceMs` → pause,
seek back to the hold frame (flagged as internal so the `seeking` listener
ignores it), `setTimeout(holdDurationMs)` → auto-resume. User seeks and
user-initiated `play` cancel the hold; **Space during a hold cancels the
auto-resume and stays paused** for editing. This stays inline in the panel —
the React Compiler forbids extracting canvas-ref/drawFrame logic into hooks.

## Export

`export_burn_in_video` gained an optional `holds` field (empty = legacy
pipeline, byte-identical, audio stream-copied). With holds:

1. `build_segment_plan` (pure, unit-tested) alternates source slices and
   frozen frames on the presentation timeline.
2. Each segment is encoded uniformly (libx264, CFR at the export fps,
   aac 48 kHz stereo or `-an`); freezes extract their frame by input-seek
   (`-ss` before `-i`, frame-accurate) and loop it with `anullsrc` silence.
3. The concat demuxer stitches segments (`-c copy`), then the shared overlay
   pass composites the PNG sequence.
4. Output duration is probed and warned about if off by more than ~1 frame.

The frontend sizes the overlay PNG sequence with the same math
(`presentationDurationMs`) and maps each overlay frame presentation → source
via `presToSource`, passing the active hold to `drawFrame` explicitly (the
live path derives it from the state machine instead). Progress split is
50/50 (PNG/FFmpeg) with holds, 70/30 without.
