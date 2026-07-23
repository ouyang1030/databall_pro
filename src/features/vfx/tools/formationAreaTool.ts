import { Triangle } from 'lucide-react'

import { drawFormationArea } from '../drawers/drawFormationArea'
import { resolveRingCenters } from '../drawers/drawLinkedRings'
import { pointInPolygon, pointToSegmentDistance, toPixel } from '../lib/hitTest'
import type { FormationAreaEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import { OUTLINE_COLOR } from './selectionStyle'

/** Half-size (px) of the square handle drawn at each node when selected. */
const HANDLE_HALF = 5

export const formationAreaTool: VfxToolDescriptor<FormationAreaEffect> = {
  kind: 'formationArea',
  toolMode: 'formationArea',
  icon: Triangle,
  i18nKey: 'telestration.vfx.formationArea',
  category: 'tactics',

  draw: drawFormationArea,

  hitTest(effect, point, dims, opts) {
    const p = toPixel(point, dims)
    const nodes = effect.nodes.map(n => toPixel(n.center, dims))
    // Inside the filled polygon, on a node, or on a connecting edge.
    if (nodes.length >= 3 && pointInPolygon(p, nodes)) return true
    for (const c of nodes) {
      if (Math.hypot(p[0] - c[0], p[1] - c[1]) <= 14 + opts.hitToleranceCSS) {
        return true
      }
    }
    for (let i = 1; i < nodes.length; i++) {
      const a = nodes[i - 1]
      const b = nodes[i]
      if (a && b && pointToSegmentDistance(p, a, b) < opts.hitToleranceCSS) {
        return true
      }
    }
    return false
  },

  drawSelection(ctx, effect, dctx) {
    const { dims } = dctx
    const centers = resolveRingCenters(
      effect.nodes,
      dctx.detections,
      dctx.trackAnchorAt
    )
    ctx.save()
    ctx.strokeStyle = OUTLINE_COLOR
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)'
    ctx.lineWidth = 1.5
    for (const c of centers) {
      const x = c[0] * dims.width
      const y = c[1] * dims.height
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
