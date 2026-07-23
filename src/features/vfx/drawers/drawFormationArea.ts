import type { FormationAreaEffect } from '../types'
import { resolveRingNodes, strokeRingChain } from './drawLinkedRings'
import type { EffectDrawer } from './types'
import {
  consecutiveDistanceSegments,
  drawSegmentDistanceLabels,
} from './drawSegmentDistanceLabels'

/**
 * Formation area — a linked-ring chain (ring at each node + connecting line)
 * with the enclosed polygon filled. The fill is painted first so the rings and
 * lines read on top; needs ≥ 3 resolved nodes to enclose an area (with fewer it
 * degrades to a plain linked chain). Nodes may follow players, so the whole
 * shape can be static, tracking, or mixed — resolved per frame like the chain.
 */
export const drawFormationArea: EffectDrawer<FormationAreaEffect> = (
  ctx,
  effect,
  dctx
) => {
  const { dims } = dctx
  const nodes = resolveRingNodes(
    effect.nodes,
    dctx.detections,
    dctx.trackAnchorAt
  )

  const fillOpacity = Math.min(...nodes.map(node => node.opacity))
  if (nodes.length >= 3 && fillOpacity > 0) {
    ctx.save()
    ctx.globalAlpha *= fillOpacity
    ctx.beginPath()
    nodes.forEach((node, i) => {
      const x = node.center[0] * dims.width
      const y = node.center[1] * dims.height
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.closePath()
    ctx.fillStyle = effect.fill
    ctx.fill()
    ctx.restore()
  }

  strokeRingChain(ctx, nodes, effect.color, effect.radiusM, dctx)
  if (effect.showDistance) {
    drawSegmentDistanceLabels(ctx, consecutiveDistanceSegments(nodes), dctx)
  }
}
