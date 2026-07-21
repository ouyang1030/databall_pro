import type { Arrow3dEffect } from '../types'
import { strokeArrow } from './drawArrow'
import { sourceDims, type EffectDrawer } from './types'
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
  // Progressive draw-in: shorten the arrow toward its start so the carpet grows
  // out along the grass; the projected head rides the truncated tip.
  const reveal = Math.min(Math.max(dctx.reveal ?? 1, 0), 1)
  const endNorm: [number, number] =
    reveal < 1
      ? [
          effect.start[0] + (effect.end[0] - effect.start[0]) * reveal,
          effect.start[1] + (effect.end[1] - effect.start[1]) * reveal,
        ]
      : [effect.end[0], effect.end[1]]

  const fallback = () =>
    strokeArrow(
      ctx,
      { start: effect.start, end: effect.end, color: effect.color, width: 4 },
      dctx.dims,
      reveal
    )

  const { calibration, dims } = dctx
  // The calibration source resolution — NOT the `<video>` element's size,
  // which may be a lower-res proxy. Using the element size here would
  // misproject the carpet whenever a proxy plays.
  const src = sourceDims(dctx)
  const videoIntrinsicW = src?.width ?? 0
  const videoIntrinsicH = src?.height ?? 0
  // Fall back to a flat 2D arrow when calibration is missing or the source
  // size isn't known yet (early frames after loadedmetadata).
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
    endNorm[0] * videoIntrinsicW,
    endNorm[1] * videoIntrinsicH,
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

  // Project every vertex to canvas up front so we can both stroke the polygon
  // and lay a gradient along the tail→tip axis (brighter at the head) for depth.
  const pts: [number, number][] = []
  for (const v of verticesM) {
    const pixel = applyHomography(inverseHomography, v)
    if (!pixel) continue
    pts.push([
      (pixel[0] / videoIntrinsicW) * dims.width,
      (pixel[1] / videoIntrinsicH) * dims.height,
    ])
  }
  if (pts.length < 3) return
  const tail = pts[0] ?? [0, 0]
  const tip = pts[3] ?? tail

  ctx.save()
  const grad = ctx.createLinearGradient(tail[0], tail[1], tip[0], tip[1])
  grad.addColorStop(0, colorWithAlpha(effect.color, 0.62))
  grad.addColorStop(1, colorWithAlpha(effect.color, 0.9))
  ctx.fillStyle = grad
  ctx.strokeStyle = darkenHex(effect.color)
  ctx.lineWidth = 1.5
  ctx.lineJoin = 'round'
  ctx.beginPath()
  pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)))
  ctx.closePath()
  ctx.fill()
  ctx.stroke()
  ctx.restore()
}
