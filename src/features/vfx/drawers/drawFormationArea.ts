import type { FormationAreaEffect } from '../types'
import { isDynamicEffect } from '../lib/effectClassify'
import { resolveRingNodes, strokeRingChain } from './drawLinkedRings'
import type { EffectDrawer } from './types'
import {
  consecutiveDistanceSegments,
  drawSegmentDistanceLabels,
} from './drawSegmentDistanceLabels'
import { DYNAMIC_METRIC_LABEL_SCALE } from './drawDistanceLabel'
import { colorWithAlpha } from '../lib/hexColor'
import { TACTICAL_AREA_FILL_ALPHA } from '../lib/tacticalAreaStyle'
import { revealPolygonFromCenter } from './reveal'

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

  const resolvedOpacity = Math.min(...nodes.map(node => node.opacity))
  if (nodes.length >= 3 && resolvedOpacity > 0) {
    const fillPoints = revealPolygonFromCenter(
      nodes.map(node => node.center),
      dctx.reveal ?? 1
    )
    ctx.save()
    ctx.globalAlpha *= resolvedOpacity
    ctx.beginPath()
    fillPoints.forEach((point, i) => {
      const x = point[0] * dims.width
      const y = point[1] * dims.height
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.closePath()
    ctx.fillStyle = colorWithAlpha(effect.color, TACTICAL_AREA_FILL_ALPHA)
    ctx.fill()
    ctx.restore()
  }

  strokeRingChain(ctx, nodes, effect.color, effect.radiusM, dctx, {
    ringStyle: effect.ringStyle,
    startMs: effect.startMs,
  })
  if (effect.showDistance) {
    drawSegmentDistanceLabels(ctx, consecutiveDistanceSegments(nodes), dctx, {
      labelScale: isDynamicEffect(effect) ? DYNAMIC_METRIC_LABEL_SCALE : 1,
    })
  }
}
