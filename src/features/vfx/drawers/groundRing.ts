import { colorWithAlpha, withAlpha } from '../lib/hexColor'
import {
  localGroundScale,
  normToFieldM,
  type Homography,
} from '../lib/projection'
import type { Vec2Norm } from '../types'
import { sourceDims, type DrawContext } from './types'

/** Vertical squash of the ground ellipse — mimics perspective foreshortening so
 *  the ring reads as lying flat on the pitch rather than facing the camera. */
export const RING_FORESHORTEN = 0.35

/**
 * Horizontal radius (px) of a ground ring of `radiusM` pitch metres centred at
 * the normalized `center`. Perspective-correct through the per-clip calibration
 * (`localGroundScale` → canvas px/metre at that point) so a ring near the camera
 * is big and one far away small; falls back to a fixed screen fraction that
 * still scales with `radiusM` when the clip is uncalibrated. Reused by both
 * legacy/simple ground rings and the extensible tracked-player ring dispatcher.
 */
export function groundRingRadiusPx(
  center: Vec2Norm,
  radiusM: number,
  dctx: Pick<DrawContext, 'dims' | 'calibration' | 'source' | 'video'>
): number {
  const { dims, calibration } = dctx
  const src = sourceDims(dctx)
  if (calibration && src) {
    const fieldM = normToFieldM(
      center,
      calibration.homography as Homography,
      src
    )
    if (fieldM) {
      const scale = localGroundScale(
        fieldM,
        calibration.inverseHomography as Homography,
        src,
        dims
      )
      // Bounded like the fallback: near a degenerate homography, or close to
      // the horizon, the local scale can be huge or vanishing, and the ring
      // would cover the frame or shrink below a pixel.
      const rx = radiusM * scale
      if (Number.isFinite(rx) && rx > 0) {
        return Math.min(Math.max(rx, MIN_RING_RADIUS_PX), maxRingRadiusPx(dims))
      }
    }
  }
  const minSide = Math.min(dims.width, dims.height)
  return Math.min(Math.max(minSide * 0.03 * radiusM, 14), maxRingRadiusPx(dims))
}

/** Paint a translucent-filled, crisp-stroked ground ellipse at pixel centre
 *  (`cx`,`cy`) with horizontal radius `rx`. */
export function strokeGroundRing(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  color: string
): void {
  ctx.save()
  ctx.beginPath()
  ctx.ellipse(cx, cy, rx, rx * RING_FORESHORTEN, 0, 0, Math.PI * 2)
  ctx.fillStyle = colorWithAlpha(color, 0.22)
  ctx.fill()
  ctx.lineWidth = Math.max(2, rx * 0.06)
  ctx.strokeStyle = withAlpha(color, 1)
  ctx.stroke()
  ctx.restore()
}

/** Smallest calibrated ring drawn, in design units — still visibly a ring. */
const MIN_RING_RADIUS_PX = 4

/** Largest ring drawn: a quarter of the frame's shorter side. */
function maxRingRadiusPx(dims: { width: number; height: number }): number {
  return Math.min(dims.width, dims.height) * 0.25
}
