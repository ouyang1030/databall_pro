import type { Arrow3dEffect } from '../types'
import { strokeArrow } from './drawArrow'
import type { EffectDrawer } from './types'
import {
  applyHomography,
  buildCarpetArrowVerticesM,
  type Homography,
} from '../lib/projection'
import { colorWithAlpha, darkenHex } from '../lib/hexColor'

/**
 * Carpet arrow lying flat on the pitch surface.  When a per-clip
 * calibration is available we project the two endpoints through
 * pixel→field, build the arrow polygon in metres, then project each
 * vertex back through field→pixel for stroke.  Without calibration
 * we degrade to a regular 2D arrow so the effect stays visible.
 */
export const drawCarpetArrow: EffectDrawer<Arrow3dEffect> = (
  ctx,
  effect,
  dctx
) => {
  const fallback = () =>
    strokeArrow(
      ctx,
      { start: effect.start, end: effect.end, color: effect.color, width: 4 },
      dctx.dims
    )

  const { video, calibration, dims } = dctx
  const videoIntrinsicW = video?.videoWidth ?? 0
  const videoIntrinsicH = video?.videoHeight ?? 0
  // Fall back to a flat 2D arrow when calibration is missing or the
  // video doesn't yet have an intrinsic size (early frames after
  // loadedmetadata).
  if (!calibration || videoIntrinsicW <= 0 || videoIntrinsicH <= 0) {
    fallback()
    return
  }
  const homography = calibration.homography as Homography
  const inverseHomography = calibration.inverseHomography as Homography

  // Normalized canvas → intrinsic source-frame pixels (where the
  // calibration's homography is valid).
  const startPx: [number, number] = [
    effect.start[0] * videoIntrinsicW,
    effect.start[1] * videoIntrinsicH,
  ]
  const endPx: [number, number] = [
    effect.end[0] * videoIntrinsicW,
    effect.end[1] * videoIntrinsicH,
  ]

  const startM = applyHomography(homography, startPx)
  const endM = applyHomography(homography, endPx)
  if (!startM || !endM) {
    // Degenerate projection (point at infinity) — fall back.
    fallback()
    return
  }

  const verticesM = buildCarpetArrowVerticesM(startM, endM, effect.shaftWidthM)
  if (verticesM.length === 0) return

  ctx.save()
  ctx.fillStyle = colorWithAlpha(effect.color, 0.78)
  ctx.strokeStyle = darkenHex(effect.color)
  ctx.lineWidth = 1.5
  ctx.lineJoin = 'round'
  ctx.beginPath()
  let moved = false
  for (const v of verticesM) {
    const pixel = applyHomography(inverseHomography, v)
    if (!pixel) continue
    const canvasX = (pixel[0] / videoIntrinsicW) * dims.width
    const canvasY = (pixel[1] / videoIntrinsicH) * dims.height
    if (!moved) {
      ctx.moveTo(canvasX, canvasY)
      moved = true
    } else {
      ctx.lineTo(canvasX, canvasY)
    }
  }
  ctx.closePath()
  ctx.fill()
  ctx.stroke()
  ctx.restore()
}
