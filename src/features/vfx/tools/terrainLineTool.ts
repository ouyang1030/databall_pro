import { Slash } from 'lucide-react'

import { drawTerrainLine } from '../drawers/drawTerrainLine'
import { pointToSegmentDistance, toPixel } from '../lib/hitTest'
import type { TerrainLineEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import { drawAdjustmentHandle } from './selectionStyle'

export const terrainLineTool: VfxToolDescriptor<TerrainLineEffect> = {
  kind: 'terrainLine',
  toolMode: 'terrainLine',
  icon: Slash,
  i18nKey: 'telestration.vfx.terrainLine',
  category: 'tactics',

  draw: drawTerrainLine,

  hitTest(effect, point, dims, opts) {
    return (
      pointToSegmentDistance(
        toPixel(point, dims),
        toPixel(effect.a, dims),
        toPixel(effect.b, dims)
      ) <
      opts.tolerance + effect.width / 2
    )
  },

  drawSelection(ctx, effect, { dims }) {
    ctx.save()
    for (const point of [effect.a, effect.b]) {
      drawAdjustmentHandle(ctx, ...toPixel(point, dims))
    }
    ctx.restore()
  },
}
