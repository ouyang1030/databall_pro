import type { Vec2Norm } from '../types'
import { fieldMeterDistance } from '../lib/fieldDistance'
import { drawDistanceLabel, formatDistanceLabel } from './drawDistanceLabel'
import { sourceDims, type DrawContext } from './types'

export interface DistanceSegment {
  a: Vec2Norm
  b: Vec2Norm
  /** Combined endpoint visibility during track-loss grace. */
  opacity?: number
}

/** Open-chain connector segments: exactly N−1, never a hidden closing edge. */
export function consecutiveDistanceSegments(
  nodes: readonly { center: Vec2Norm; opacity: number }[]
): DistanceSegment[] {
  const segments: DistanceSegment[] = []
  for (let i = 1; i < nodes.length; i++) {
    const a = nodes[i - 1]
    const b = nodes[i]
    if (!a || !b) continue
    segments.push({
      a: a.center,
      b: b.center,
      opacity: Math.min(a.opacity, b.opacity),
    })
  }
  return segments
}

const COLLISION_X_PX = 96
const COLLISION_Y_PX = 34

/** Move a label upward until it no longer occupies the same compact region as
 * an earlier label. Deterministic order keeps preview and export identical. */
export function avoidDistanceLabelOverlap(
  anchor: readonly [number, number],
  placed: readonly (readonly [number, number])[]
): [number, number] {
  const next: [number, number] = [anchor[0], anchor[1]]
  for (let attempt = 0; attempt < 4; attempt++) {
    const overlaps = placed.filter(
      other =>
        Math.abs(next[0] - other[0]) < COLLISION_X_PX &&
        Math.abs(next[1] - other[1]) < COLLISION_Y_PX
    )
    if (overlaps.length === 0) break
    next[1] = Math.min(...overlaps.map(other => other[1] - COLLISION_Y_PX))
  }
  return next
}

/** Draw one calibrated label per supplied visible connector. The caller owns
 * which segments exist (open ring chains use N−1; man marking supplies one). */
export function drawSegmentDistanceLabels(
  ctx: CanvasRenderingContext2D,
  segments: readonly DistanceSegment[],
  dctx: DrawContext
): void {
  if (!dctx.calibration) return
  const src = sourceDims(dctx)
  if (!src) return

  const placed: [number, number][] = []
  for (const segment of segments) {
    const opacity = Math.min(Math.max(segment.opacity ?? 1, 0), 1)
    if (opacity <= 0) continue
    const meters = fieldMeterDistance(
      segment.a,
      segment.b,
      dctx.calibration,
      src
    )
    if (meters == null) continue
    const rawAnchor: [number, number] = [
      ((segment.a[0] + segment.b[0]) / 2) * dctx.dims.width,
      ((segment.a[1] + segment.b[1]) / 2) * dctx.dims.height,
    ]
    const anchor = avoidDistanceLabelOverlap(rawAnchor, placed)
    placed.push(anchor)

    ctx.save()
    ctx.globalAlpha *= opacity
    drawDistanceLabel(
      ctx,
      formatDistanceLabel(meters),
      anchor,
      dctx.dims,
      dctx.animationMs ?? performance.now()
    )
    ctx.restore()
  }
}
