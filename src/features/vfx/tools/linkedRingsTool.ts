import { Waypoints } from 'lucide-react'

import { drawLinkedRings, resolveRingCenters } from '../drawers/drawLinkedRings'
import { pointToSegmentDistance, toPixel } from '../lib/hitTest'
import type { LinkedRingsEffect } from '../types'
import type { VfxToolDescriptor } from './types'
import { OUTLINE_COLOR } from './selectionStyle'

/** Half-size (px) of the square handle drawn at each node when selected. */
const HANDLE_HALF = 5

export const linkedRingsTool: VfxToolDescriptor<LinkedRingsEffect> = {
  kind: 'linkedRings',
  toolMode: 'linkedRings',
  icon: Waypoints,
  i18nKey: 'telestration.vfx.linkedRings',
  category: 'common',

  draw: drawLinkedRings,

  hitTest(effect, point, dims, opts) {
    // Test the click against the stored node chain (centres + connecting
    // segments). Bound nodes ride the live feet, but their stored centre is a
    // good enough click target — matching the other track-bound effects.
    const p = toPixel(point, dims)
    const nodes = effect.nodes.map(n => toPixel(n.center, dims))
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
