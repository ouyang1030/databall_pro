import type { CarpetRectEffect } from '../types'
import { sourceDims, type EffectDrawer } from './types'
import {
  buildFieldRectCornersM,
  fieldMToCanvas,
  normToFieldM,
  type Homography,
} from '../lib/projection'

/**
 * Rectangle painted flat on the pitch — a pressing zone / channel / block. The
 * two corners are field-axis-aligned opposite corners: the drawer builds the
 * 4-corner rectangle in pitch metres and projects field→canvas, so it renders as
 * a grass-hugging trapezoid with correct near-big / far-small perspective.
 *
 * Corner source, in order of preference: stored `aField`/`bField` (grass-locked,
 * captured at commit) → derived live from the screen corners via the current
 * calibration → a plain screen rectangle when there's no calibration at all
 * (so the effect stays visible if drawn before calibrating).
 */
export const drawCarpetRect: EffectDrawer<CarpetRectEffect> = (
  ctx,
  effect,
  dctx
) => {
  const { calibration, dims } = dctx
  const src = sourceDims(dctx)

  const screenRect = () => {
    const x1 = effect.a[0] * dims.width
    const y1 = effect.a[1] * dims.height
    const x2 = effect.b[0] * dims.width
    const y2 = effect.b[1] * dims.height
    strokeQuad(
      ctx,
      [
        [x1, y1],
        [x2, y1],
        [x2, y2],
        [x1, y2],
      ],
      effect
    )
  }

  if (!calibration || !src || src.width <= 0 || src.height <= 0) {
    screenRect()
    return
  }
  const homography = calibration.homography as Homography
  const invH = calibration.inverseHomography as Homography

  // Field corners: prefer the grass-locked ones, else derive from the screen
  // corners through the current calibration.
  const aM =
    effect.aField ?? normToFieldM(effect.a, homography, src) ?? undefined
  const bM =
    effect.bField ?? normToFieldM(effect.b, homography, src) ?? undefined
  if (!aM || !bM) {
    screenRect()
    return
  }

  const cornersM = buildFieldRectCornersM(aM, bM)
  const canvas: [number, number][] = []
  for (const m of cornersM) {
    const c = fieldMToCanvas(m, invH, src, dims)
    if (!c) {
      screenRect()
      return
    }
    canvas.push(c)
  }
  strokeQuad(ctx, canvas, effect)
}

/** Fill + stroke a 4-point polygon (canvas pixels). */
function strokeQuad(
  ctx: CanvasRenderingContext2D,
  pts: readonly [number, number][],
  style: { fill: string; stroke: string; strokeWidth: number }
): void {
  if (pts.length < 3) return
  ctx.save()
  ctx.beginPath()
  pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)))
  ctx.closePath()
  ctx.fillStyle = style.fill
  ctx.fill()
  ctx.strokeStyle = style.stroke
  ctx.lineWidth = style.strokeWidth
  ctx.lineJoin = 'round'
  ctx.stroke()
  ctx.restore()
}
