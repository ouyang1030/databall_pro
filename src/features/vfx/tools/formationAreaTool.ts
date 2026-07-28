import { Triangle } from 'lucide-react'

import { drawFormationArea } from '../drawers/drawFormationArea'
import { resolveRingCenters } from '../drawers/drawLinkedRings'
import { pointInPolygon, toPixel } from '../lib/hitTest'
import type { FormationAreaEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import { drawNodeHandles, nodeChainHitTest } from './nodeChain'

export const formationAreaTool: VfxToolDescriptor<FormationAreaEffect> = {
  kind: 'formationArea',
  toolMode: 'formationArea',
  icon: Triangle,
  i18nKey: 'telestration.vfx.formationArea',
  category: 'tactics',

  draw: drawFormationArea,

  hitTest(effect, point, dims, opts) {
    // The filled shape is clickable too, not just its outline.
    const nodes = effect.nodes.map(n => toPixel(n.center, dims))
    if (nodes.length >= 3 && pointInPolygon(toPixel(point, dims), nodes)) {
      return true
    }
    return nodeChainHitTest(effect.nodes, point, dims, opts.hitToleranceCSS)
  },

  drawSelection(ctx, effect, dctx) {
    drawNodeHandles(
      ctx,
      resolveRingCenters(effect.nodes, dctx.detections, dctx.trackAnchorAt),
      dctx.dims
    )
  },
}
