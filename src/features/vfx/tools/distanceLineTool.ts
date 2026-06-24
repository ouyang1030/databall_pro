import { Ruler } from 'lucide-react'

import { drawDistanceLine } from '../drawers/drawDistanceLine'
import { pointToSegmentDistance, toPixel } from '../lib/hitTest'
import type { DistanceLineEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import { strokeTwoPointSelection } from './twoPointSelection'

export const distanceLineTool: VfxToolDescriptor<DistanceLineEffect> = {
  kind: 'distanceLine',
  toolMode: 'distanceLine',
  icon: Ruler,
  i18nKey: 'telestration.vfx.distanceLineTool',
  category: 'analysis',

  draw: drawDistanceLine,

  hitTest(effect, point, dims, opts) {
    return (
      pointToSegmentDistance(
        toPixel(point, dims),
        toPixel(effect.a, dims),
        toPixel(effect.b, dims)
      ) < opts.hitToleranceCSS
    )
  },

  drawSelection(ctx, effect, dctx) {
    strokeTwoPointSelection(ctx, effect.a, effect.b, dctx.dims)
  },
}
