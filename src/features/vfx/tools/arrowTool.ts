import { ArrowUpRight } from 'lucide-react'

import {
  arrowPathPointPx,
  drawArrow,
  resolveArrowLook,
} from '../drawers/drawArrow'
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

/** Straight segments the rendered centreline is split into for hit-testing. */
const ARROW_HIT_SAMPLES = 24

export const arrowTool: VfxToolDescriptor<ArrowEffect> = {
  kind: 'arrow',
  toolMode: 'arrow',
  icon: ArrowUpRight,
  i18nKey: 'telestration.vfx.arrow',
  category: 'basic',

  draw: drawArrow,

  hitTest(effect, point, dims, opts) {
    // Tested along the centreline the drawer renders — the bowed curve, the
    // wave — sampled finely enough that no stretch of it is out of reach.
    // A keyframed arrow arrives already at its pose for this frame
    // (`resolveDrawnGeometry`). Distance is in CSS pixels so
    // `hitToleranceCSS` is honoured equally in both axes. The chord and the
    // control point alone missed the middle of a strongly bent curve.
    const p = toPixel(point, dims)
    const reach = opts.hitToleranceCSS + effect.width / 2
    let previous = arrowPathPointPx(effect, dims, 0)
    if (!previous) {
      // A sub-pixel arrow has no path; treat it as a point.
      const [sx, sy] = toPixel(effect.start, dims)
      return Math.hypot(p[0] - sx, p[1] - sy) < reach
    }
    for (let i = 1; i <= ARROW_HIT_SAMPLES; i++) {
      const next = arrowPathPointPx(effect, dims, i / ARROW_HIT_SAMPLES)
      if (!next) continue
      if (pointToSegmentDistance(p, previous, next) < reach) return true
      previous = next
    }
    return false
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
