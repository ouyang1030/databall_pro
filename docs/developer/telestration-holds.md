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
(`presToSource`, `sourceToPres`, `playbackToPres`, `presentationDurationMs`,
`isEffectVisibleInPresentation`) — pure functions shared by both consumers,
so preview and export cannot drift.

The **Timer** (a tactics tool) follows the same rule. It persists sorted counting
intervals as source timestamps (`TimerEffect.segments`) and derives its label
with `timerElapsedAt`. A running timer therefore receives the same frozen
`sourceMs` for every presentation frame inside a hold: the displayed value
does not advance until source playback resumes. Preview, scrubbing and burn-in
export all use this same calculation.

The **Move Player** effect (a tactics tool) is also deliberately static. Creation crops
the detected player's current bbox off the **playing `<video>` element**, which
on a 4K clip is the ~1080p proxy rather than the source grid (see
[4K proxy playback](./telestration-vfx.md)),
grows an edge-connected matte through grass and painted-line colours, then feathers and de-spills the
silhouette. The detection bbox protects neutral kit and the central torso from
the background flood, preventing white shirts from being mistaken for pitch
lines. A foreground-only unsharp pass restores local detail without changing
the matte; the drawer disables a second smoothing pass so distant players keep
whatever definition the playback source gives them — full resolution on clips
that play the original, proxy resolution on clips that play a proxy. The PNG data URL is embedded with normalized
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

One deliberate exception: the motion of a ring that **follows a player**
(`radar-orbit` on a bound Halo, Linked Rings node or Man Marking pair) runs on
source time (`trackedPlayerRingMotionMs(currentMs, …)`), so pausing freezes
it at the current phase, as `vfx-player-follow` specifies. It is a follow, not
a loop; do not move it to `animationMs`.

## Data model

```
HoldSegment { id, sourceMs, holdDurationMs }      // types.ts
VfxEffectBase.holdId?: string                      // hold membership
VfxEffectBase.enter?: EnterSpec                    // entrance schedule
EnterSpec { kind: 'none'|'auto'|'fade', durationMs, delayMs }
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
  "hold + afterwards"; neither → the whole clip, or the effect's own window.
  **Display time** in the bar over a drawing (`components/EffectTime.tsx`)
  offers these three through `setFreezeScope` and sets the numbers. What moves
  with the video cannot be on a hold (`canFreeze`): a Timer and everything that
  follows a player.
- `startMs` and `endMs` are frame times, like `sourceMs`. A paused video stands
  a little after its frame's PTS, so `drawFrame` shows an effect that is visible
  at either time: one that ends on the frame on screen does not vanish there.

## Entrance animations (the third clock consumer)

Every drawer already owns a _generation_ animation — strokes clip their path
parameter, Zone and Formation Area expand from their visual centre, Vision Cone
fans from its apex, tracked rings rise over 900 ms. What `EnterSpec` adds is a
**schedule**: without `delayMs` every drawing on a frozen frame starts the
instant it becomes visible, so a stepwise explanation cannot be authored.

All of the policy is pure, in `lib/enterAnimation.ts`: which channel a kind
animates on (`geometry` vs. `fade` — text and magnifier have no geometry
reveal, so their `auto` degrades to an opacity ramp), each kind's built-in
duration, the default a committed drawing receives, hold clamping, and the
linear progress the draw loop feeds back.

**One subtraction, two origins.** Entrance elapsed time is
`presentationNowMs - sourceToPres(holdSourceMs ?? startMs ?? 0)`, where
`presentationNowMs` is `presCtx.animationMs` in export, the hold clock's
presentation position during a playing hold, and `playbackToPres(currentMs)`
during ordinary playback. The frame of a hold is shown once more as the video
goes on; `playbackToPres` puts it at the end of the hold there, since
`sourceToPres` would take every entrance back to its start and make the drawing
blink. Inside a hold the export and preview expressions
reduce to the same number, so parity is structural rather than a convention two
code paths must keep agreeing on — and the hold clock's `playbackRate` scaling
is honoured, which raw wall time would not be. While the editor is _paused for
authoring_ presentation time is frozen, so the entrance falls back to the live
visibility clock (`revealStartRef`); the toolbar's replay button drops that
entry and ticks the overlay once.

**Nothing is rewritten for drawers.** `enterRenderState` hands back a synthetic
`reveal` and `revealElapsedMs` scaled onto each family's built-in constant, so a
configured duration reaches both the 450 ms shape reveals and the 900 ms ring
entrances without any drawer knowing this module exists.

**An absent `enter` means "as before".** D14's contract holds: an effect that
declares no entrance keeps its live preview reveal and exports fully formed. No
payload version bump, no migration. Drawings committed onto a hold are the ones
that receive a default (`auto` at the kind's native duration, delayed by
`attachedCount × 300 ms`) at the single attach point, `attachToHold` in
`vfxStore` — used by every commit path (arrows and shapes, Zone, Linked Rings,
Formation Area, Vision Cone, a Man Marking snapshot) — so the sequence is the
default behaviour of the freeze workflow without any UI step.

## Leaving

A drawing fades over its last 250 ms (at most a quarter of its time) instead of
vanishing from one frame to the next: at the end of its freeze when it exists
only there, otherwise at its `endMs`. `exitAlpha` (`lib/exitFade.ts`) is evaluated
on the same presentation clock as the entrances, in preview and export. Nothing
fades while the frame is paused for editing, or at the end of the clip.

## Playback source handover

`useProxySource` resolves a clip's playback source, but it deliberately does
_not_ change `playbackPath` when a proxy finishes encoding mid-session. Driving
that through the `src` prop cannot preserve the position: React mutates the
element during commit, and by the time any effect runs `currentTime` has been
reset — there is no hook between "React decided to change src" and "the element
reloaded". So the finished proxy is published as `swapTarget` and
`TelestrationPanel` performs the handover imperatively, capturing the resume
state first.

The swap waits for a quiet moment — paused, not seeking, metadata loaded, no
freeze hold running, no burn-in export in flight — and listens for `pause` /
`seeked` / `loadedmetadata` rather than polling, since those are exactly the
moments the gate can open. Reloading a _playing_ element would leave a visible
gap, which is a poor trade for a smoothness win the analyst has been working
without for the last few minutes anyway.

Decision logic is pure in `telestration/lib/playbackSourceSwap.ts`
(`captureResumeState`, `canSwapNow`, `resumeSeekTarget`); only the mutation
stays inline in the panel, for the same React-Compiler reason the draw loop
does.

## Store (vfxStore)

- `holds` is per-clip state; `addEffect(effect, { holdAtMs })` joins the
  hold at that exact frame or spawns one (`defaults.defaultHoldMs`) — effect
  and hold land in **one** history snapshot so a single ⌘Z reverts the
  gesture. `removeHold` cascades to attached effects, also one snapshot.
- "That exact frame" is equality on `sourceMs` (`holdForFrame`): callers pass
  the displayed frame's PTS or that frame's existing hold time
  (`holdSourceMsForDisplayedFrame`). No millisecond tolerance decides which
  hold a drawing joins — 24 ms is more than a frame at 50/60 fps.
- Hold durations are bounded to 0.5 s – 10 min (`MIN_HOLD_DURATION_MS`,
  `MAX_HOLD_DURATION_MS`) in the store, the editor and on load.
- History snapshots include `holds`; `setHolds` (hydration) resets history.

## Persistence

One JSON blob per clip in the `vfx_holds` table (migration v20), versioned
by `HOLDS_PAYLOAD_VERSION` in `effectSchema.ts`. Commands:
`load_vfx_holds` / `save_vfx_holds` (null payload deletes the row).
`useVfxPersistence` loads it with the effects (any effect whose hold is
missing degrades to whole-clip) and mirrors store changes back, debounced,
with a flush on unmount or clip switch. If the holds cannot be read, they are
neither shown nor written for that session, and effects keep their `holdId`;
if the effects cannot be read, the clip is read-only until it loads. Every
write for a clip goes through one queue shared by all hook instances, and a
load waits for it, so a quick A → B → A switch cannot read or overwrite stale
values. The flush writes every latest pending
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
value requests another rAF only while a reveal, a wall-clock Shine or a playing
hold is active. A completed static frame therefore stops scheduling work, while a
paused seek can start a finite reveal burst again. A playing hold redraws until
it ends because its clock runs at the playback rate: at half speed an entrance
takes twice its wall time, and stopping earlier left it half-drawn.
A hold at source time 0 is armed only by a genuine user playback start at the
beginning of the clip. Initial metadata/seek callbacks and the hold's own
auto-resume do not retrigger it.

## Export

Burn-in is a session of four commands: `begin_burn_in_export`, one awaited
`push_burn_in_overlay_batch` per picture, `finish_burn_in_export`, and
`cancel_burn_in_export`, which can come at any time. One FFmpeg reads the clip and the
drawings (`image2pipe`) and encodes the result once:

- The page draws one transparent PNG per picture of the result, at the clip's own size and
  rate (`burnInFps`). Fast halves rates above 30, the other presets rates above 60.
- `fps` puts the clip on the same grid, so every drawing lies on the picture it was made for.
  It takes the picture nearest to each moment, and so does the page (`timeOfExportedPicture`):
  the pictures of a phone's clip do not come at even intervals.
- A freeze lasts a whole number of pictures (`wholeFramesMs`). `setpts` moves everything
  after the frozen picture back by that many, and `fps` repeats the picture in the gap. The
  sound is silent there and is encoded again as AAC.
- Without freezes, FFmpeg copies sound if all candidate tracks use known MP4 codecs.
  Otherwise it encodes the automatically selected track as AAC, including A-law from
  MOV and Windows Media Audio from MKV. Silent clips stay silent.
- `tpad` holds the last picture as long as drawings arrive, for clips whose sound is longer
  than their picture. The drawings end the export.
- Players take HD without a colour tag for BT.709. Such a clip is tagged before the drawings
  go on it, otherwise FFmpeg converts their colours with BT.601.
- An [HDR](./ffmpeg-runtime.md#hdr-video) clip is converted before the drawings go on it.

The first drawing tries the encoders in the order given in
[ffmpeg-runtime.md](./ffmpeg-runtime.md#encoders). The first that encodes it is kept to the
end, because the drawings are not kept and could not be sent again.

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

Up to four workers make the PNGs, fewer on a small computer. While they do, the
page draws the next pictures, at most one more than there are workers, so a slow
FFmpeg holds up the drawing instead of filling the memory. Frames without any
drawing share one blank PNG. Webviews without `OffscreenCanvas` (macOS before
13.3) make the PNGs on the page's thread, one at a time.
Rust validates sequence number, PNG signature, per-frame/batch limits and the
final frame count. The global registry lock is released before child-process
I/O. While export is active, the header action becomes a progress-labelled
Cancel control; its abort signal reaches native code at once, even while FFmpeg
keeps a picture waiting. FFmpeg writes a partial MP4 beside the output, and only
a complete export replaces it. Failure, cancellation, window close and app exit
end FFmpeg and remove the partial file. A failure carries the first line FFmpeg
printed, which names the cause.

The automated five-minute/30 fps, 4K-sized producer stress case renders 9,000
logical frames as 9,000 acknowledged calls and asserts that no call exceeds
one frame. The tests in `burn_in.rs` export numbered pictures with numbered
drawings through a real FFmpeg and compare every picture of the result, at
several rates and with freezes. They also run every encoder the computer has:
`cargo test --lib burn_in -- --nocapture` lists those that cannot be used.

Effects that read the picture use `BurnInSourceFrameController`, a hidden media
element loaded from the original clip rather than the interactive proxy. Only an
HDR clip is read from its proxy, which has the colours of the exported picture
(`pathOfPictures`). An export with a magnifier waits until that is made, and fails
if it cannot be. Each presentation frame maps to source time, snaps through the
frame index, waits for `seeked` and `requestVideoFrameCallback`, and verifies the
decoded `mediaTime` within half a source-frame interval. A repeated PTS in a hold
reuses the confirmed frame. `prepare` sends the video on to the next picture as
soon as one is drawn.
`DrawContext.sourceFrame` makes this pixel source explicit; the drawer never
falls back to an unrelated editor frame. A picture that is copied into a drawing
is read through WebGL: the macOS webview brightens a video on a 2D canvas to suit
the screen, and the copy would stand out in the exported file.
