/**
 * Shared signature contract for VFX effect drawers.
 *
 * Two drawer families live under `drawers/`:
 *
 *   1. **Effect drawers** — render a user-created `VfxEffect` (arrow,
 *      line, zone, text, magnifier, carpet arrow, …).  All effect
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
import type { VfxEffect } from '../types'

export interface DrawContext {
  /** Canvas dimensions + DPR. */
  dims: VideoOverlayDimensions
  /** Current playback position in ms — drives keyframe interpolation
   *  on Arrow, and is what callers use to gate per-effect visibility. */
  currentMs: number
  /** Live `<video>` element under the canvas.  Magnifier samples it
   *  via `drawImage`; carpet arrow reads `videoWidth/Height` so its
   *  homography projection uses source-frame coords.  `null` between
   *  unmount cycles or before `loadedmetadata`. */
  video: HTMLVideoElement | null
  /** Per-clip field calibration when one exists.  Carpet arrow uses
   *  the homography pair; future pitch-aware tools (offside line,
   *  carpet zone) read it the same way. */
  calibration: FieldCalibration | null
}

export type EffectDrawer<E extends VfxEffect> = (
  ctx: CanvasRenderingContext2D,
  effect: E,
  dctx: DrawContext
) => void
