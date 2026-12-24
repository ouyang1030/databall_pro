/**
 * Shared signature contract for VFX effect drawers.
 *
 * Two drawer families live under `drawers/`:
 *
 *   1. **Effect drawers** — render a user-created `VfxEffect` (arrow,
 *      zone, text, magnifier, carpet arrow, …).  All effect
 *      drawers follow the `EffectDrawer` signature so they're
 *      interchangeable through a `kind → drawer` lookup table.
 *
 *   2. **Layer drawers** — render overlays driven directly by AI data (the
 *      debug detection box).  These take per-frame tracking input, not a
 *      VfxEffect, so they keep their own bespoke signatures. Halo and
 *      Spotlight used to be layers; they are effects now.
 *
 * `DrawContext` bundles the per-frame inputs every effect drawer might
 * need so we don't end up with a parameter list that grows by 1 every
 * time a new drawer needs e.g. a calibration handle.
 */

import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import type { FieldCalibration } from '@/lib/bindings'
import type { Detection, VfxEffect } from '../types'
import type { PictureMap } from '../lib/groundLock'
import type { PlacedPlate } from '../lib/playerPlate'
import type { TrackFollowAnchor } from '../lib/trackFollow'
import type { SpotlightTrailSegment } from '../lib/spotlightTrail'

export interface DrawSourceFrame {
  /** Changes whenever `image` shows another picture. */
  id: number
  image: CanvasImageSource & TexImageSource
  width: number
  height: number
}

export interface DrawContext {
  /** The frame in design units (`lib/designSpace.ts`), which the context is
   *  already scaled by. `dpr` is backing-store pixels per unit: only shadows,
   *  which ignore the transform, need it (`shadow.ts`). */
  dims: VideoOverlayDimensions
  /** Current playback position in ms — drives keyframe interpolation
   *  on Arrow, and is what callers use to gate per-effect visibility. */
  currentMs: number
  /**
   * Visual-animation clock in milliseconds. Live playback uses source time,
   * paused/held editing uses wall time, and burn-in export uses presentation
   * time so looping shine effects animate consistently in every surface.
   */
  animationMs?: number
  /** Live `<video>` element under the canvas. Used for preview metadata and
   *  legacy source-dimension fallback; pixel-copying effects use
   *  `sourceFrame`. `null` between unmount cycles or before metadata. */
  video: HTMLVideoElement | null
  /**
   * Explicit pixel source for effects that copy the underlying video.
   * Preview supplies the editor video; offline export supplies a separately
   * confirmed original-video frame. Magnifier never reaches through `video`
   * because that may be a proxy or show a different playback time.
   */
  sourceFrame?: DrawSourceFrame | null
  /** The clip's **source** resolution — the pixel space the calibration
   *  homography lives in. Decoupled from `video.videoWidth/Height` because
   *  the element may be playing a lower-res *proxy* (4K-smoothness feature):
   *  homography-based drawers (carpet arrow, distance labels) MUST use this,
   *  not the element's intrinsic size, or they misproject on a proxy.
   *  `null` falls the drawers back to the element size (no proxy / legacy). */
  source: { width: number; height: number } | null
  /** Per-clip field calibration when one exists.  Carpet arrow uses
   *  the homography pair; future pitch-aware tools (offside line,
   *  carpet zone) read it the same way. */
  calibration: FieldCalibration | null
  /** Where the picture of the frame at `sourceMs` is on this one, for drawings
   *  locked to the pitch. Null while the clip is not calibrated. */
  pictureMapFrom?: (sourceMs: number) => PictureMap | null
  /** Tracked detections for the current frame. Effects that anchor to a
   *  player by `trackId` (e.g. the man-marking pair) look up feet here.
   *  Empty when there's no tracking data for this frame. */
  detections: readonly Detection[]
  /**
   * Interpolated follow anchor for a player at this exact frame — the same
   * resolver the single-anchor follows use (`getTrackAnchorAt`), which bridges
   * the gaps between sampled tracking frames and keeps following through a
   * brief track loss. `detections` alone only carries the last *sampled* frame,
   * so multi-anchor effects (linked rings / formation area) that resolve one
   * position per node must prefer this. The panel supplies it for preview and
   * export alike; drawers still fall back to `detections` when it is absent
   * (tests, standalone rendering).
   */
  trackAnchorAt?: (trackId: number) => TrackFollowAnchor | null
  /**
   * Resolve a followed player's bounded past path into current-canvas pixels.
   * Supplied by the panel so the drawer stays agnostic to detection buffering
   * and time-varying calibration.
   */
  trackTrailAt?: (
    trackId: number,
    durationMs: number
  ) => readonly SpotlightTrailSegment[]
  /** This frame's player plates by effect id, placed together. One whose player
   *  is out of the picture is missing, and all are in a clip that is not matched
   *  to the data. */
  plates?: ReadonlyMap<string, PlacedPlate>
  /** Progressive draw-in fraction [0,1]. Line-shaped effects draw only up to
   *  this fraction of their path, so they *grow* from tail to tip when they
   *  first appear; Zone, Formation Area, Vision Cone, Terrain Line, Timer and
   *  Move Player map it to their own reveal. Absent / `>= 1` = fully drawn —
   *  the default for drag previews, for export of an effect without an
   *  explicit `enter`, and once the grow-in has finished. An explicit `enter`
   *  drives it in export too. See `drawers/reveal.ts`. */
  reveal?: number
  /**
   * Raw time since the effect became visible. Interactive preview supplies a
   * wall clock; burn-in export supplies presentation elapsed time. Specialized
   * effects map it to their own duration (for example 900 ms player rings
   * versus the standard 450 ms shape reveal).
   */
  revealElapsedMs?: number
  /** True when `revealElapsedMs` is presentation time — in export, and in
   * preview for an effect with an explicit `enter` — so an entrance advances
   * inside a freeze hold even though `currentMs` remains frozen. */
  revealElapsedFromPresentation?: boolean
  /** Label paints waiting for the players to be cut out of the ground effects.
   *  Set by `paintEffectLayers`; drawers go through `paintAboveOccluders`. */
  aboveOccluders?: (() => void)[]
}

/**
 * The part of a `DrawContext` that decides *where* an effect is on this frame
 * — player anchors, calibration, source resolution — as opposed to how it is
 * painted. Hit-testing and the authoring toolbar need exactly this, and build
 * it without a canvas.
 */
export type GeometryContext = Pick<
  DrawContext,
  | 'calibration'
  | 'source'
  | 'video'
  | 'pictureMapFrom'
  | 'detections'
  | 'trackAnchorAt'
> &
  Partial<Pick<DrawContext, 'currentMs'>>

/** The source resolution the homography lives in: the explicit `source`
 *  (original clip dims) when known, else the `<video>` element's intrinsic
 *  size (correct when no proxy is in play). `null` before `loadedmetadata`. */
export function sourceDims(
  dctx: Pick<DrawContext, 'source' | 'video'>
): { width: number; height: number } | null {
  if (dctx.source && dctx.source.width > 0 && dctx.source.height > 0) {
    return dctx.source
  }
  const v = dctx.video
  return v && v.videoWidth > 0 && v.videoHeight > 0
    ? { width: v.videoWidth, height: v.videoHeight }
    : null
}

export type EffectDrawer<E extends VfxEffect> = (
  ctx: CanvasRenderingContext2D,
  effect: E,
  dctx: DrawContext
) => void
