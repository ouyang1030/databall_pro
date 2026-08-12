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
primes that cache before its ordered overlay-frame stream. PNG-only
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
with a flush on unmount or clip switch. The flush writes every latest pending
effect update before the subscription is detached, so a quick edit followed by
navigation cannot lose the final value. Telestration resolves persistence
against the open project root; choosing a separate clips folder changes media
browsing only and never redirects VFX rows into a second `project.sqlite`.

Closing the Telestration window additionally waits for pending and in-flight
effect/hold writes before directly destroying that webview. The main window's
Rust shutdown path runs from `Destroyed`, not the initial `CloseRequested`,
preserving persistence ordering on Windows and Linux.

Frame navigation regression fixtures cover real lossless 24, 25, 29.97 and
60 fps clips plus an irregular-PTS VFR clip. Rust runs the media through the
production FFmpeg `showinfo` parser; frontend tests then exercise playback-time
lookup, scrub boundaries, adjacent-frame stepping and rVFC `mediaTime` use with
the decoded PTS sequences.

## Preview hold state machine

The panel owns the media-element transitions, while monotonic presentation-time
math lives in the pure `lib/holdClock.ts` helper. The rVFC draw loop calls
`holdTick` once per displayed frame: contiguous forward playback crossing a
hold's `sourceMs` pauses and seeks back to the hold frame (flagged as internal
so the `seeking` listener ignores it). The deadline is
`remainingPresentationMs / playbackRate`; a `ratechange` samples the old clock,
retimes the remainder and replaces the timeout without restarting the hold.
Generation tokens make the replaced callback harmless. User seeks and
user-initiated `play` cancel the hold; **Space during a hold cancels the
auto-resume and stays paused** for editing.

Paused visual animation is demand-driven by `VideoOverlay`: an `onFrame` return
value requests another rAF only while a reveal or wall-clock Shine is active.
A completed static frame therefore stops scheduling work, while a paused seek
can start a finite reveal burst again.
A hold at source time 0 is armed only by a genuine user playback start at the
beginning of the clip. Initial metadata/seek callbacks and the hold's own
auto-resume do not retrigger it.

## Export

Burn-in is a stateful, typed four-command session:
`begin_burn_in_export` → one or more awaited
`push_burn_in_overlay_batch` calls → `finish_burn_in_export`, with
`cancel_burn_in_export` as the idempotent terminal path. Empty `holds` keeps
the direct-source base and stream-copied audio. With holds:

1. `build_segment_plan` (pure, unit-tested) alternates source slices and
   frozen frames on the presentation timeline.
2. Each segment is encoded uniformly (libx264, CFR at the export fps,
   aac 48 kHz stereo or `-an`); freezes extract their frame by input-seek
   (`-ss` before `-i`, frame-accurate) and loop it with `anullsrc` silence.
3. The concat demuxer stitches segments (`-c copy`), then the shared overlay
   pass consumes transparent PNGs through FFmpeg `image2pipe`.
4. Output duration is probed and warned about if off by more than ~1 frame.

All hold intermediates intentionally remain `libx264` in the first hardware
export phase. On the first real overlay frame, native code tries eligible
VideoToolbox/NVENC/QSV final encoders and then `libx264`. The selected final
encoder is fixed once the streamed export starts because acknowledged PNG
frames are not retained for replay.

The frontend sizes the overlay frame stream with the same math
(`presentationDurationMs`) and maps each overlay frame presentation → source
via `presToSource`, passing the active hold to `drawFrame` explicitly (the
live path derives it from the state machine instead). Rendering and native
encoding progress are combined because image production and FFmpeg now overlap.

Export clones the complete effect/hold model before opening the render loop.
Every streamed frame reads that immutable snapshot, while clip selection, the
property panel and canvas interaction remain disabled until cleanup finishes.
Authoring-only state (selection outlines, drafts, player-lock dots and
calibration handles) is excluded from the export draw state.

The producer keeps at most one PNG frame and 64 MiB in one awaited batch.
Rust validates sequence number, PNG signature, per-frame/batch limits and the
final frame count. The global registry lock is released before child-process
I/O. While export is active, the header action becomes a progress-labelled
Cancel control; its abort signal immediately reaches native code, including
the base-video preparation interval. FFmpeg
writes a sibling partial MP4, and only a successful, verified finish replaces
the selected output. Failure, cancellation, window close and app exit close
stdin, terminate/wait for FFmpeg, and remove partial/intermediate files.

The automated five-minute/30 fps, 4K-sized producer stress case renders 9,000
logical frames as 9,000 acknowledged calls and asserts that no call exceeds
one frame. Unlike the former path's 9,000 overlay-file writes, the streamed
path writes no overlay sequence to disk. A real FFmpeg smoke test additionally
checks that ten piped PNGs produce ten output frames and a one-second duration;
hardware encode throughput remains a release-QA measurement rather than a
timing assertion in CI.

Magnifier uses `BurnInSourceFrameController`, a hidden media element loaded
from the original clip rather than the interactive proxy. Each presentation
frame maps to source time, snaps through the frame index, waits for `seeked`
and `requestVideoFrameCallback`, and verifies the decoded `mediaTime` within
half a source-frame interval. A repeated PTS in a hold reuses the confirmed
frame. `DrawContext.sourceFrame` makes this pixel source explicit; the drawer
never falls back to an unrelated editor frame.
