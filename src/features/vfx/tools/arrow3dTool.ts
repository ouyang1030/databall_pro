import { Move3d } from 'lucide-react'

import { drawCarpetArrow } from '../drawers/drawCarpetArrow'
import { pointToSegmentDistance, toPixel } from '../lib/hitTest'
import type { Arrow3dEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import { strokeTwoPointSelection } from './twoPointSelection'

export const arrow3dTool: VfxToolDescriptor<Arrow3dEffect> = {
  kind: 'arrow3d',
  toolMode: 'arrow3d',
  icon: Move3d,
  i18nKey: 'telestration.vfx.arrow3d',
  category: 'arrows',

  draw: drawCarpetArrow,

  hitTest(effect, point, dims, opts) {
    // Use the baseline segment for hit testing — the projected carpet
    // polygon would be ideal but cheap-segment is good enough for the
    // click forgiveness ranges users actually click in.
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
