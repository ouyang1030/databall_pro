import type { Detection, LinkedRingNode, Vec2Norm } from '../types'
import { isDynamicEffect } from '../lib/effectClassify'
import { feetOfTrack } from '../lib/trackAnchor'
import type { DrawContext } from './types'
import { groundRingRadiusPx, strokeGroundRing } from './groundRing'
import type { EffectDrawer } from './types'
import type { LinkedRingsEffect } from '../types'
import {
  consecutiveDistanceSegments,
  drawSegmentDistanceLabels,
} from './drawSegmentDistanceLabels'
import { DYNAMIC_METRIC_LABEL_SCALE } from './drawDistanceLabel'

/** Connecting-line colour — white for contrast against grass and kit, matching
 *  the reference look (red rings joined by a white line). */
const LINK_COLOR = 'rgba(255, 255, 255, 0.95)'

/**
 * Resolve each node's on-screen anchor this frame. Static nodes stay at their
 * stored centres; bound nodes ride the exact-time player feet. The centre-only
 * wrapper retains the stored point for selection geometry when a track is
 * absent, while `resolveRingNodes` exposes opacity 0 so drawers never paint or
 * measure that stale point.
 *
 * `trackAnchorAt` (DrawContext) is preferred when present: tracking is sampled
 * every N frames, so the raw `detections` of the last sampled frame make a
 * bound ring stutter — or sit still, when the sample that frame has no such
 * track. The anchor resolver interpolates between samples and rides through a
 * brief track loss, which is what the single-anchor follows already use.
 */
export function resolveRingCenters(
  nodes: readonly LinkedRingNode[],
  detections: readonly Detection[],
  trackAnchorAt?: (trackId: number) => {
    feet: Vec2Norm
    opacity: number
  } | null
): Vec2Norm[] {
  return resolveRingNodes(nodes, detections, trackAnchorAt).map(n => n.center)
}

export interface ResolvedRingNode {
  center: Vec2Norm
  /** 0 means a bound track is unavailable past grace; 0–1 fades in grace. */
  opacity: number
}

/** Resolve positions together with track availability. When an exact-time
 * resolver exists, a missing track never snaps back to its stale saved centre. */
export function resolveRingNodes(
  nodes: readonly LinkedRingNode[],
  detections: readonly Detection[],
  trackAnchorAt?: (
    trackId: number
  ) => { feet: Vec2Norm; opacity: number } | null
): ResolvedRingNode[] {
  return nodes.map(node => {
    if (node.trackId === undefined) return { center: node.center, opacity: 1 }
    if (trackAnchorAt) {
      const anchor = trackAnchorAt(node.trackId)
      return anchor
        ? { center: anchor.feet, opacity: anchor.opacity }
        : { center: node.center, opacity: 0 }
    }
    const feet = feetOfTrack(detections, node.trackId)
    return feet
      ? { center: feet, opacity: 1 }
      : { center: node.center, opacity: 0 }
  })
}

/**
 * Draw the ring chain: a connecting polyline (under) plus a ground ring at each
 * resolved centre (on top). `centers` are normalized [0,1]. Each ring is sized
 * in pitch metres (perspective-correct when calibrated), matching the spotlight.
 */
export function strokeRingChain(
  ctx: CanvasRenderingContext2D,
  nodes: readonly ResolvedRingNode[],
  color: string,
  radiusM: number,
  dctx: DrawContext
): void {
  const { dims } = dctx
  if (nodes.length === 0) return
  const pts = nodes.map(
    node => [node.center[0] * dims.width, node.center[1] * dims.height] as const
  )

  if (pts.length >= 2) {
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]
      const b = pts[i]
      const opacity = Math.min(
        nodes[i - 1]?.opacity ?? 0,
        nodes[i]?.opacity ?? 0
      )
      if (!a || !b || opacity <= 0) continue
      ctx.save()
      ctx.globalAlpha *= opacity
      ctx.strokeStyle = LINK_COLOR
      ctx.lineWidth = 3
      ctx.lineJoin = 'round'
      ctx.lineCap = 'round'
      ctx.shadowColor = 'rgba(0, 0, 0, 0.55)'
      ctx.shadowBlur = 3
      ctx.beginPath()
      ctx.moveTo(a[0], a[1])
      ctx.lineTo(b[0], b[1])
      ctx.stroke()
      ctx.restore()
    }
  }

  nodes.forEach((node, i) => {
    if (node.opacity <= 0) return
    const [x, y] = pts[i] ?? [0, 0]
    ctx.save()
    ctx.globalAlpha *= node.opacity
    strokeGroundRing(
      ctx,
      x,
      y,
      groundRingRadiusPx(node.center, radiusM, dctx),
      color
    )
    ctx.restore()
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
  const nodes = resolveRingNodes(
    effect.nodes,
    dctx.detections,
    dctx.trackAnchorAt
  )
  strokeRingChain(ctx, nodes, effect.color, effect.radiusM, dctx)
  if (effect.showDistance) {
    drawSegmentDistanceLabels(ctx, consecutiveDistanceSegments(nodes), dctx, {
      labelScale: isDynamicEffect(effect) ? DYNAMIC_METRIC_LABEL_SCALE : 1,
    })
  }
}
