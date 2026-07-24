import { ArrowUpRight } from 'lucide-react'

import { drawArrow, resolveArrowLook } from '../drawers/drawArrow'
import { interpolateArrowAt } from '../lib/interpolation'
import { pointToSegmentDistance, toPixel } from '../lib/hitTest'
import type { ArrowEffect, Vec2Norm } from '../types'
import type { VfxToolDescriptor } from './types'
import {
  drawAdjustmentHandle,
  OUTLINE_COLOR,
  OUTLINE_DASH,
  OUTLINE_LINE_WIDTH,
  OUTLINE_PAD_PX,
} from './selectionStyle'

/**
 * Where the curve (mid) drag-handle sits for an arrow: its explicit control
 * point (or the legacy-curved synthetic one), else the chord midpoint — so a
 * straight arrow always offers a grabbable point to bend from.
 */
export function arrowMidHandle(
  effect: Pick<
    ArrowEffect,
    'start' | 'end' | 'style' | 'head' | 'dashed' | 'mid'
  >
): Vec2Norm {
  const { mid } = resolveArrowLook(effect)
  if (mid) return mid
  return [
    (effect.start[0] + effect.end[0]) / 2,
    (effect.start[1] + effect.end[1]) / 2,
  ]
}

export const arrowTool: VfxToolDescriptor<ArrowEffect> = {
  kind: 'arrow',
  toolMode: 'arrow',
  icon: ArrowUpRight,
  i18nKey: 'telestration.vfx.arrow',
  category: 'basic',

  draw: drawArrow,

  hitTest(effect, point, dims, opts) {
    // Animated arrows hit-test against the interpolated geometry so the
    // click target tracks what the user sees at currentMs.  But hitTest
    // doesn't know currentMs — use the static start/end as a reasonable
    // approximation for now (the Select-tool flow already handles
    // endpoint-drag using a fresh interpolation read).  Distance is
    // computed in CSS pixels so `hitToleranceCSS` is honoured in both
    // axes equally; see comment on `hitTestEffects`.  A curved arrow is
    // additionally hit near its control point so the bowed shaft stays
    // clickable away from the chord.
    if (
      pointToSegmentDistance(
        toPixel(point, dims),
        toPixel(effect.start, dims),
        toPixel(effect.end, dims)
      ) < opts.hitToleranceCSS
    ) {
      return true
    }
    const { mid } = resolveArrowLook(effect)
    if (!mid) return false
    const [px, py] = toPixel(point, dims)
    const [mx, my] = toPixel(mid, dims)
    return Math.hypot(px - mx, py - my) < opts.hitToleranceCSS * 1.5
  },

  drawSelection(ctx, effect, dctx) {
    const { dims, currentMs } = dctx
    const { start, end } = interpolateArrowAt(effect, currentMs)
    const x1 = start[0] * dims.width
    const y1 = start[1] * dims.height
    const x2 = end[0] * dims.width
    const y2 = end[1] * dims.height
    const pad = OUTLINE_PAD_PX
    const minX = Math.min(x1, x2) - pad
    const minY = Math.min(y1, y2) - pad
    const maxX = Math.max(x1, x2) + pad
    const maxY = Math.max(y1, y2) + pad

    ctx.save()
    ctx.strokeStyle = OUTLINE_COLOR
    ctx.lineWidth = OUTLINE_LINE_WIDTH
    ctx.setLineDash([...OUTLINE_DASH])
    ctx.strokeRect(minX, minY, maxX - minX, maxY - minY)

    // Compact circular endpoint handles stay readable without covering the
    // arrow geometry.
    ctx.setLineDash([])
    for (const [hx, hy] of [[x1, y1] as const, [x2, y2] as const]) {
      drawAdjustmentHandle(ctx, hx, hy)
    }

    // Curve handle uses the same compact circle at the control point (or chord
    // midpoint for a straight arrow), riding the animation delta for keyframed
    // arrows. Skipped for a wavy Dribble arrow, whose shaft isn't bendable.
    if (effect.wavy) {
      ctx.restore()
      return
    }
    const [smx, smy] = arrowMidHandle(effect)
    const mnx = smx + (start[0] + end[0] - effect.start[0] - effect.end[0]) / 2
    const mny = smy + (start[1] + end[1] - effect.start[1] - effect.end[1]) / 2
    const mx = mnx * dims.width
    const my = mny * dims.height
    drawAdjustmentHandle(ctx, mx, my)
    ctx.restore()
  },
}
