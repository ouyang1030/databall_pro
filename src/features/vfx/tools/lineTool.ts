import { Minus } from 'lucide-react'

import { drawLine } from '../drawers/drawLine'
import { pointToSegmentDistance, toPixel } from '../lib/hitTest'
import type { LineEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import { strokeTwoPointSelection } from './twoPointSelection'

export const lineTool: VfxToolDescriptor<LineEffect> = {
  kind: 'line',
  toolMode: 'line',
  icon: Minus,
  i18nKey: 'telestration.vfx.line',
  category: 'analysis',

  draw: drawLine,

  hitTest(effect, point, dims, opts) {
    return (
      pointToSegmentDistance(
        toPixel(point, dims),
        toPixel(effect.start, dims),
        toPixel(effect.end, dims)
      ) < opts.hitToleranceCSS
    )
  },

  drawSelection(ctx, effect, dctx) {
    strokeTwoPointSelection(ctx, effect.start, effect.end, dctx.dims)
  },
}
