import type { Detection, LinkedRingNode, Vec2Norm } from '../types'
import { feetOfTrack } from '../lib/trackAnchor'
import type { DrawContext } from './types'
import { groundRingRadiusPx, strokeGroundRing } from './groundRing'
import type { EffectDrawer } from './types'
import type { LinkedRingsEffect } from '../types'

/** Connecting-line colour — white for contrast against grass and kit, matching
 *  the reference look (red rings joined by a white line). */
const LINK_COLOR = 'rgba(255, 255, 255, 0.95)'

/**
 * Resolve each node's on-screen anchor this frame: a node bound to a player
 * rides that player's feet (falling back to its stored `center` while the track
 * is missing), a static node stays at `center`. Shared by the linked-rings and
 * formation-area drawers (a formation area is a linked-ring chain plus a fill).
 */
export function resolveRingCenters(
  nodes: readonly LinkedRingNode[],
  detections: readonly Detection[]
): Vec2Norm[] {
  return nodes.map(n =>
    n.trackId !== undefined
      ? (feetOfTrack(detections, n.trackId) ?? n.center)
      : n.center
  )
}

/**
 * Draw the ring chain: a connecting polyline (under) plus a ground ring at each
 * resolved centre (on top). `centers` are normalized [0,1]. Each ring is sized
 * in pitch metres (perspective-correct when calibrated), matching the spotlight.
 */
export function strokeRingChain(
  ctx: CanvasRenderingContext2D,
  centers: readonly Vec2Norm[],
  color: string,
  radiusM: number,
  dctx: DrawContext
): void {
  const { dims } = dctx
  if (centers.length === 0) return
  const pts = centers.map(c => [c[0] * dims.width, c[1] * dims.height] as const)

  if (pts.length >= 2) {
    ctx.save()
    ctx.strokeStyle = LINK_COLOR
    ctx.lineWidth = 3
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)'
    ctx.shadowBlur = 3
    ctx.beginPath()
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)))
    ctx.stroke()
    ctx.restore()
  }

  centers.forEach((c, i) => {
    const [x, y] = pts[i] ?? [0, 0]
    strokeGroundRing(ctx, x, y, groundRingRadiusPx(c, radiusM, dctx), color)
  })
}

/**
 * Linked rings: a ground ring at each node joined by a connecting polyline.
 * Nodes may follow players (dynamic) or sit statically.
 */
export const drawLinkedRings: EffectDrawer<LinkedRingsEffect> = (
  ctx,
  effect,
  dctx
) => {
  const centers = resolveRingCenters(effect.nodes, dctx.detections)
  strokeRingChain(ctx, centers, effect.color, effect.radiusM, dctx)
}
