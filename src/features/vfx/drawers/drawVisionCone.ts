import type { VisionConeEffect } from '../types'
import { colorWithAlpha } from '../lib/hexColor'
import { shinePhase } from './drawShine'
import type { EffectDrawer } from './types'

/**
 * Player vision cone — a wedge from the apex (player) out to two far edge
 * points. The triangle is filled with a **shine** gradient: a soft veil with a
 * brighter band that sweeps from the apex out to the far edge and loops (the
 * "scanning vision" look), plus bright edge lines down each side. Purely
 * screen-space and static in geometry; only the sweep animates.
 *
 * The sweep is driven by `performance.now()` (same clock as the arrow shine),
 * so it travels during playback and, while the video is static, the panel's
 * paused rAF loop keeps redrawing it (see the shine loop, which now also ticks
 * when a vision cone is present).
 */
export const drawVisionCone: EffectDrawer<VisionConeEffect> = (
  ctx,
  effect,
  dctx
) => {
  const { dims } = dctx
  const ax = effect.apex[0] * dims.width
  const ay = effect.apex[1] * dims.height
  const lx = effect.left[0] * dims.width
  const ly = effect.left[1] * dims.height
  const rx = effect.right[0] * dims.width
  const ry = effect.right[1] * dims.height
  // Midpoint of the far edge — the gradient axis runs apex → here.
  const fx = (lx + rx) / 2
  const fy = (ly + ry) / 2

  ctx.save()

  // Shine fill: a bright band sweeping apex → far along the gradient axis, over
  // a faint base veil. `t` (eased loop) is the band's position; clamped off the
  // exact ends so the three colour stops stay strictly ascending.
  const t = Math.min(0.999, Math.max(0.001, shinePhase(performance.now())))
  const grad = ctx.createLinearGradient(ax, ay, fx, fy)
  grad.addColorStop(0, colorWithAlpha(effect.color, 0.05))
  grad.addColorStop(t, colorWithAlpha(effect.color, 0.5))
  grad.addColorStop(1, colorWithAlpha(effect.color, 0.14))
  ctx.beginPath()
  ctx.moveTo(ax, ay)
  ctx.lineTo(lx, ly)
  ctx.lineTo(rx, ry)
  ctx.closePath()
  ctx.fillStyle = grad
  ctx.fill()

  // Boundary lines: each edge is stroked with a gradient that is bright at the
  // apex and fades toward its far endpoint, so the cone dissolves into distance
  // instead of ending in a hard line. A soft dark shadow keeps them legible over
  // any grass.
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.shadowColor = 'rgba(0, 0, 0, 0.5)'
  ctx.shadowBlur = 3
  const edges: [number, number][] = [
    [lx, ly],
    [rx, ry],
  ]
  for (const [ex, ey] of edges) {
    const edge = ctx.createLinearGradient(ax, ay, ex, ey)
    edge.addColorStop(0, colorWithAlpha(effect.color, 1))
    edge.addColorStop(0.65, colorWithAlpha(effect.color, 0.85))
    edge.addColorStop(1, colorWithAlpha(effect.color, 0.12))
    ctx.strokeStyle = edge
    ctx.lineWidth = 2.5
    ctx.beginPath()
    ctx.moveTo(ax, ay)
    ctx.lineTo(ex, ey)
    ctx.stroke()
  }

  ctx.restore()
}
