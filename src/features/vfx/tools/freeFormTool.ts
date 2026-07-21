import { Pencil } from 'lucide-react'

import { drawFreeForm } from '../drawers/drawFreeForm'
import { pointToSegmentDistance, toPixel } from '../lib/hitTest'
import type { FreeFormEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import {
  OUTLINE_COLOR,
  OUTLINE_DASH,
  OUTLINE_LINE_WIDTH,
  OUTLINE_PAD_PX,
} from './selectionStyle'

function freeFormBounds(effect: FreeFormEffect, width: number, height: number) {
  const xs = effect.points.map(point => point[0] * width)
  const ys = effect.points.map(point => point[1] * height)
  return {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  }
}

export const freeFormTool: VfxToolDescriptor<FreeFormEffect> = {
  kind: 'freeForm',
  toolMode: 'freeForm',
  icon: Pencil,
  i18nKey: 'telestration.vfx.freeForm',
  category: 'basic',

  draw: drawFreeForm,

  hitTest(effect, point, dims, opts) {
    const target = toPixel(point, dims)
    for (let i = 1; i < effect.points.length; i++) {
      const previous = effect.points[i - 1]
      const current = effect.points[i]
      if (
        previous &&
        current &&
        pointToSegmentDistance(
          target,
          toPixel(previous, dims),
          toPixel(current, dims)
        ) < opts.hitToleranceCSS
      ) {
        return true
      }
    }
    return false
  },

  drawSelection(ctx, effect, dctx) {
    if (effect.points.length === 0) return
    const bounds = freeFormBounds(effect, dctx.dims.width, dctx.dims.height)
    const pad = OUTLINE_PAD_PX
    ctx.save()
    ctx.strokeStyle = OUTLINE_COLOR
    ctx.lineWidth = OUTLINE_LINE_WIDTH
    ctx.setLineDash([...OUTLINE_DASH])
    ctx.strokeRect(
      bounds.minX - pad,
      bounds.minY - pad,
      bounds.maxX - bounds.minX + pad * 2,
      bounds.maxY - bounds.minY + pad * 2
    )
    ctx.restore()
  },
}
