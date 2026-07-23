import { Square } from 'lucide-react'

import { drawCarpetRect } from '../drawers/drawCarpetRect'
import type { CarpetRectEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import { strokeTwoPointSelection } from './twoPointSelection'

export const carpetRectTool: VfxToolDescriptor<CarpetRectEffect> = {
  kind: 'carpetRect',
  toolMode: 'carpetRect',
  icon: Square,
  i18nKey: 'telestration.vfx.carpetRect',
  category: 'tactics',

  draw: drawCarpetRect,

  hitTest(effect, point, dims, opts) {
    // Hit-test the screen bounding box the user dragged (the projected carpet
    // trapezoid differs, but this is where they aimed).
    const minX = Math.min(effect.a[0], effect.b[0])
    const maxX = Math.max(effect.a[0], effect.b[0])
    const minY = Math.min(effect.a[1], effect.b[1])
    const maxY = Math.max(effect.a[1], effect.b[1])
    const tx = opts.hitToleranceCSS / Math.max(dims.width, 1)
    const ty = opts.hitToleranceCSS / Math.max(dims.height, 1)
    return (
      point[0] >= minX - tx &&
      point[0] <= maxX + tx &&
      point[1] >= minY - ty &&
      point[1] <= maxY + ty
    )
  },

  drawSelection(ctx, effect, dctx) {
    strokeTwoPointSelection(ctx, effect.a, effect.b, dctx.dims)
  },
}
