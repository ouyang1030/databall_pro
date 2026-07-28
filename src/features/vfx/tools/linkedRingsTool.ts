import { Waypoints } from 'lucide-react'

import { drawLinkedRings, resolveRingCenters } from '../drawers/drawLinkedRings'
import type { LinkedRingsEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import { drawNodeHandles, nodeChainHitTest } from './nodeChain'

export const linkedRingsTool: VfxToolDescriptor<LinkedRingsEffect> = {
  kind: 'linkedRings',
  toolMode: 'linkedRings',
  icon: Waypoints,
  i18nKey: 'telestration.vfx.linkedRings',
  category: 'common',

  draw: drawLinkedRings,

  hitTest(effect, point, dims, opts) {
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
