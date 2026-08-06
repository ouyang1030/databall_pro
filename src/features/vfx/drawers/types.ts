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
 *   2. **Layer drawers** — render auto-tracking overlays driven by AI
 *      data (halo, spotlight, ball trail, debug detection box).  These
 *      take per-frame tracking input, not a VfxEffect, so they keep
 *      their own bespoke signatures.
 *
 * `DrawContext` bundles the per-frame inputs every effect drawer might
 * need so we don't end up with a parameter list that grows by 1 every
 * time a new drawer needs e.g. a calibration handle.
 */

import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import type { FieldCalibration } from '@/lib/bindings'
import type { Detection, VfxEffect } from '../types'
import type { TrackFollowAnchor } from '../lib/trackFollow'
import type { SpotlightTrailSegment } from '../lib/spotlightTrail'

export interface DrawSourceFrame {
  image: CanvasImageSource
  width: number
  height: number
}

export interface DrawContext {
  /** Canvas dimensions + DPR. */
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
   * position per node must prefer this. Absent in export / preview contexts,
   * where callers fall back to `detections`.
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
  /** Progressive draw-in fraction [0,1] for line-shaped effects (arrow, lob
   *  arc, carpet arrow): the effect is drawn only up to this
   *  fraction of its path so it *grows* from tail to tip when it first appears.
   *  Absent / `>= 1` = fully drawn — the default for previews, export, and
   *  effects whose grow-in has finished. See `drawers/reveal.ts`. */
  reveal?: number
  /**
   * Raw time since the effect became visible. Interactive preview supplies a
   * wall clock; burn-in export supplies presentation elapsed time. Specialized
   * effects map it to their own duration (for example 900 ms player rings
   * versus the standard 450 ms shape reveal).
   */
  revealElapsedMs?: number
  /** Export uses presentation elapsed time so a static entrance can advance
   * inside a freeze hold even though `currentMs` remains frozen. */
  revealElapsedFromPresentation?: boolean
}

/** The source resolution the homography lives in: the explicit `source`
 *  (original clip dims) when known, else the `<video>` element's intrinsic
 *  size (correct when no proxy is in play). `null` before `loadedmetadata`. */
export function sourceDims(
  dctx: DrawContext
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
