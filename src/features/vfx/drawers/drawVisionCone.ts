import type { VisionConeEffect } from '../types'
import { colorWithAlpha } from '../lib/hexColor'
import { shineEndpointFade, shinePhase } from './drawShine'
import { setShadow } from './shadow'
import type { EffectDrawer } from './types'

/** Fill opacity of the resting veil at the player and at the far edge, and of
 *  the band sweeping over it. */
const VEIL_APEX_ALPHA = 0.05
const VEIL_FAR_ALPHA = 0.14
const BAND_ALPHA = 0.5

/**
 * Player vision cone — a wedge from the apex (player) out to two far edge
 * points. The triangle is filled with a **shine** gradient: a soft veil with a
 * brighter band that sweeps from the apex out to the far edge and loops (the
 * "scanning vision" look), plus bright edge lines down each side. Purely
 * screen-space and static in persisted geometry. The transient authoring
 * reveal fans both far endpoints out from the apex; once complete, only the
 * sweep continues animating.
 *
 * The sweep uses `DrawContext.animationMs`, matching the arrow shine clock, so
 * paused preview and deterministic export share the same phase source.
 */
export const drawVisionCone: EffectDrawer<VisionConeEffect> = (
  ctx,
  effect,
  dctx
) => {
  const { dims } = dctx
  const reveal = Math.min(Math.max(dctx.reveal ?? 1, 0), 1)
  // Avoid zero-length CanvasGradient endpoints on the first reveal frame.
  if (reveal <= 0) return
  const ax = effect.apex[0] * dims.width
  const ay = effect.apex[1] * dims.height
  const fullLx = effect.left[0] * dims.width
  const fullLy = effect.left[1] * dims.height
  const fullRx = effect.right[0] * dims.width
  const fullRy = effect.right[1] * dims.height
  const lx = ax + (fullLx - ax) * reveal
  const ly = ay + (fullLy - ay) * reveal
  const rx = ax + (fullRx - ax) * reveal
  const ry = ay + (fullRy - ay) * reveal
  // Midpoint of the far edge — the gradient axis runs apex → here.
  const fx = (lx + rx) / 2
  const fy = (ly + ry) / 2

  ctx.save()

  // Shine fill: a bright band sweeping apex → far along the gradient axis, over
  // a faint base veil. `t` (eased loop) is the band's position; clamped off the
  // exact ends so the three colour stops stay strictly ascending. The band
  // sinks into the veil at both ends, so the loop restarts without a jump.
  const t = Math.min(
    0.999,
    Math.max(0.001, shinePhase(dctx.animationMs ?? performance.now()))
  )
  const veil = VEIL_APEX_ALPHA + (VEIL_FAR_ALPHA - VEIL_APEX_ALPHA) * t
  const band = veil + (BAND_ALPHA - veil) * shineEndpointFade(t)
  const grad = ctx.createLinearGradient(ax, ay, fx, fy)
  grad.addColorStop(0, colorWithAlpha(effect.color, VEIL_APEX_ALPHA))
  grad.addColorStop(t, colorWithAlpha(effect.color, band))
  grad.addColorStop(1, colorWithAlpha(effect.color, VEIL_FAR_ALPHA))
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
  setShadow(ctx, dims, { color: 'rgba(0, 0, 0, 0.5)', blur: 3 })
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
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(ax, ay)
    ctx.lineTo(ex, ey)
    ctx.stroke()
  }

  ctx.restore()
}
