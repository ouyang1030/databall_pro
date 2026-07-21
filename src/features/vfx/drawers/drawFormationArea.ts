import type { FormationAreaEffect } from '../types'
import { resolveRingCenters, strokeRingChain } from './drawLinkedRings'
import type { EffectDrawer } from './types'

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
  const centers = resolveRingCenters(effect.nodes, dctx.detections)

  if (centers.length >= 3) {
    ctx.save()
    ctx.beginPath()
    centers.forEach((c, i) => {
      const x = c[0] * dims.width
      const y = c[1] * dims.height
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.closePath()
    ctx.fillStyle = effect.fill
    ctx.fill()
    ctx.restore()
  }

  strokeRingChain(ctx, centers, effect.color, effect.radiusM, dctx)
}
