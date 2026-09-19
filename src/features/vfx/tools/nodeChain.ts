/**
 * Shared selection behaviour for effects built from a chain of nodes
 * (Linked Rings, Formation Area).
 *
 * Both tools answer "did the user click me?" the same way — near a node centre
 * or near a connecting segment — and both draw the same circular handles when
 * selected. Keeping one copy means a change to the grab radius or the handle
 * size cannot land on one tool and not the other, which would read as one of
 * them being broken.
 */

import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import { pointToSegmentDistance, toPixel } from '../lib/hitTest'
import type { Vec2Norm } from '../types'
import {
  ADJUSTMENT_HANDLE_RADIUS_PX,
  drawAdjustmentHandle,
} from './selectionStyle'

/** Compact visible radius; the independent grab radius stays forgiving. */
export const NODE_HANDLE_RADIUS_PX = ADJUSTMENT_HANDLE_RADIUS_PX

/** Grab radius (px) around a node centre, before the caller's tolerance. */
const NODE_GRAB_RADIUS_PX = 14

/**
 * True when `point` lands on a node centre or on a segment between two nodes.
 *
 * Bound nodes arrive already resolved to their players' current feet
 * (`resolveDrawnGeometry`), so the centres tested are the ones drawn.
 */
export function nodeChainHitTest(
  nodes: readonly { center: Vec2Norm }[],
  point: Vec2Norm,
  dims: VideoOverlayDimensions,
  hitToleranceCSS: number
): boolean {
  const p = toPixel(point, dims)
  const centers = nodes.map(n => toPixel(n.center, dims))
  for (const c of centers) {
    if (
      Math.hypot(p[0] - c[0], p[1] - c[1]) <=
      NODE_GRAB_RADIUS_PX + hitToleranceCSS
    ) {
      return true
    }
  }
  for (let i = 1; i < centers.length; i++) {
    const a = centers[i - 1]
    const b = centers[i]
    if (a && b && pointToSegmentDistance(p, a, b) < hitToleranceCSS) {
      return true
    }
  }
  return false
}

/** Draws the compact circular handle every node of a selected chain shows. */
export function drawNodeHandles(
  ctx: CanvasRenderingContext2D,
  centers: readonly Vec2Norm[],
  dims: VideoOverlayDimensions
): void {
  ctx.save()
  for (const c of centers) {
    const x = c[0] * dims.width
    const y = c[1] * dims.height
    drawAdjustmentHandle(ctx, x, y)
  }
  ctx.restore()
}
