import { Eye } from 'lucide-react'

import { drawVisionCone } from '../drawers/drawVisionCone'
import { pointInPolygon, pointToSegmentDistance, toPixel } from '../lib/hitTest'
import type { VisionConeEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import { OUTLINE_COLOR } from './selectionStyle'

/** Half-size (px) of the square handle drawn at each corner when selected. */
const HANDLE_HALF = 5

export const visionConeTool: VfxToolDescriptor<VisionConeEffect> = {
  kind: 'visionCone',
  toolMode: 'visionCone',
  icon: Eye,
  i18nKey: 'telestration.vfx.visionCone',
  category: 'tactics',

  draw: drawVisionCone,

  hitTest(effect, point, dims, opts) {
    const p = toPixel(point, dims)
    const apex = toPixel(effect.apex, dims)
    const left = toPixel(effect.left, dims)
    const right = toPixel(effect.right, dims)
    if (pointInPolygon(p, [apex, left, right])) return true
    return (
      pointToSegmentDistance(p, apex, left) < opts.hitToleranceCSS ||
      pointToSegmentDistance(p, apex, right) < opts.hitToleranceCSS
    )
  },

  drawSelection(ctx, effect, dctx) {
    const { dims } = dctx
    ctx.save()
    ctx.strokeStyle = OUTLINE_COLOR
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)'
    ctx.lineWidth = 1.5
    for (const pt of [effect.apex, effect.left, effect.right]) {
      const x = pt[0] * dims.width
      const y = pt[1] * dims.height
      ctx.fillRect(
        x - HANDLE_HALF,
        y - HANDLE_HALF,
        HANDLE_HALF * 2,
        HANDLE_HALF * 2
      )
      ctx.strokeRect(
        x - HANDLE_HALF,
        y - HANDLE_HALF,
        HANDLE_HALF * 2,
        HANDLE_HALF * 2
      )
    }
    ctx.restore()
  },
}
