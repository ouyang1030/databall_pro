import type { Vec2Norm } from '../types'
import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import { fieldMeterDistance } from '../lib/fieldDistance'
import {
  drawDistanceLabel,
  formatDistanceLabel,
  measureDistanceLabel,
  type DistanceLabelLayout,
} from './drawDistanceLabel'
import { paintAboveOccluders } from './effectLayers'
import { sourceDims, type DrawContext } from './types'

export interface DistanceSegment {
  a: Vec2Norm
  b: Vec2Norm
  /** Combined endpoint visibility during track-loss grace. */
  opacity?: number
  /** Unit screen-pixel normal pointing away from a closed polygon's interior. */
  labelNormal?: readonly [x: number, y: number]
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

/** Closed polygon edges: N vertices produce N measured sides, including the
 * final vertex back to the first. */
export function closedDistanceSegments(
  points: readonly Vec2Norm[],
  dims?: VideoOverlayDimensions
): DistanceSegment[] {
  if (points.length < 2) return []
  const pixels = dims
    ? points.map(
        point => [point[0] * dims.width, point[1] * dims.height] as const
      )
    : null
  const twiceArea =
    pixels?.reduce((sum, point, index) => {
      const next = pixels[(index + 1) % pixels.length] ?? point
      return sum + point[0] * next[1] - next[0] * point[1]
    }, 0) ?? 0

  return points.flatMap((a, index) => {
    const b = points[(index + 1) % points.length]
    if (!b) return []
    const pixelA = pixels?.[index]
    const pixelB = pixels?.[(index + 1) % points.length]
    if (!pixelA || !pixelB || Math.abs(twiceArea) < 1e-6) return [{ a, b }]
    const dx = pixelB[0] - pixelA[0]
    const dy = pixelB[1] - pixelA[1]
    const length = Math.hypot(dx, dy)
    if (length <= 0) return [{ a, b }]
    // Screen y grows downward: positive signed area is clockwise. The polygon
    // interior is then on the edge's right, so its outward direction is left.
    const labelNormal: readonly [number, number] =
      twiceArea > 0 ? [dy / length, -dx / length] : [-dy / length, dx / length]
    return [{ a, b, labelNormal }]
  })
}

const COLLISION_X_PX = 96
const COLLISION_Y_PX = 34
const POLYGON_LABEL_TANGENT_OFFSETS_PX = [0, 12, -12, 24, -24] as const
const POLYGON_LABEL_OUTWARD_OFFSETS_PX = [0, 8, 16] as const
const LABEL_COLLISION_PADDING_PX = 3

export interface SegmentDistanceLabelOptions {
  /** Smaller scale for labels whose geometry follows player tracks. */
  labelScale?: number
  /** Exact layouts which edge labels must not cover (for example Zone area). */
  reservedLayouts?: readonly DistanceLabelLayout[]
}

interface LabelSize {
  width: number
  height: number
}

function centeredLabelRect(
  anchor: readonly [number, number],
  dims: VideoOverlayDimensions,
  size: LabelSize
): Pick<DistanceLabelLayout, 'x' | 'y' | 'width' | 'height'> {
  const margin = 4
  const maxX = Math.max(margin, dims.width - size.width - margin)
  const maxY = Math.max(margin, dims.height - size.height - margin)
  return {
    x: Math.min(Math.max(anchor[0] - size.width / 2, margin), maxX),
    y: Math.min(Math.max(anchor[1] - size.height / 2, margin), maxY),
    width: size.width,
    height: size.height,
  }
}

function collisionArea(
  a: Pick<DistanceLabelLayout, 'x' | 'y' | 'width' | 'height'>,
  b: Pick<DistanceLabelLayout, 'x' | 'y' | 'width' | 'height'>
): number {
  const overlapX =
    Math.min(a.x + a.width, b.x + b.width) -
    Math.max(a.x, b.x) +
    LABEL_COLLISION_PADDING_PX
  const overlapY =
    Math.min(a.y + a.height, b.y + b.height) -
    Math.max(a.y, b.y) +
    LABEL_COLLISION_PADDING_PX
  return Math.max(0, overlapX) * Math.max(0, overlapY)
}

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

/** Keep a closed-polygon label close to its own edge. Candidates use the
 * measured pill rectangle, first shifting gently along the edge and only then
 * moving a capped 8–16 px farther outward. The bounded search prevents the
 * large threshold-driven jumps that dynamic Zone deformation used to cause. */
export function placePolygonDistanceLabel(
  preferredAnchor: readonly [number, number],
  normal: readonly [number, number],
  dims: VideoOverlayDimensions,
  size: LabelSize,
  placed: readonly Pick<DistanceLabelLayout, 'x' | 'y' | 'width' | 'height'>[]
): [number, number] {
  const tangent: readonly [number, number] = [-normal[1], normal[0]]
  let bestAnchor: [number, number] = [preferredAnchor[0], preferredAnchor[1]]
  let bestOverlap = Number.POSITIVE_INFINITY

  for (const outward of POLYGON_LABEL_OUTWARD_OFFSETS_PX) {
    for (const along of POLYGON_LABEL_TANGENT_OFFSETS_PX) {
      const candidate: [number, number] = [
        preferredAnchor[0] + normal[0] * outward + tangent[0] * along,
        preferredAnchor[1] + normal[1] * outward + tangent[1] * along,
      ]
      const rect = centeredLabelRect(candidate, dims, size)
      const overlap = placed.reduce(
        (sum, other) => sum + collisionArea(rect, other),
        0
      )
      if (overlap === 0) return candidate
      if (overlap < bestOverlap) {
        bestOverlap = overlap
        bestAnchor = candidate
      }
    }
  }
  return bestAnchor
}

/** Draw one calibrated label per supplied visible connector. The caller owns
 * which segments exist (open ring chains use N−1; man marking supplies one). */
export function drawSegmentDistanceLabels(
  ctx: CanvasRenderingContext2D,
  segments: readonly DistanceSegment[],
  dctx: DrawContext,
  options: SegmentDistanceLabelOptions = {}
): void {
  if (!dctx.calibration) return
  const src = sourceDims(dctx)
  if (!src) return

  const placedAnchors: [number, number][] = []
  const placedLayouts: DistanceLabelLayout[] = [
    ...(options.reservedLayouts ?? []),
  ]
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
    const label = formatDistanceLabel(meters)
    const rawAnchor: [number, number] = [
      ((segment.a[0] + segment.b[0]) / 2) * dctx.dims.width,
      ((segment.a[1] + segment.b[1]) / 2) * dctx.dims.height,
    ]
    const labelGapPx = Math.max(16, dctx.dims.height * 0.045)
    const outwardAnchor: [number, number] = segment.labelNormal
      ? [
          rawAnchor[0] + segment.labelNormal[0] * labelGapPx,
          rawAnchor[1] + segment.labelNormal[1] * labelGapPx,
        ]
      : rawAnchor
    const placement = segment.labelNormal ? 'center' : 'above'
    const labelOptions = {
      placement,
      scale: options.labelScale,
    } as const
    const preferredLayout = measureDistanceLabel(
      ctx,
      label,
      outwardAnchor,
      dctx.dims,
      labelOptions
    )
    const anchor = segment.labelNormal
      ? placePolygonDistanceLabel(
          outwardAnchor,
          segment.labelNormal,
          dctx.dims,
          preferredLayout,
          placedLayouts
        )
      : avoidDistanceLabelOverlap(outwardAnchor, placedAnchors)
    const layout = measureDistanceLabel(
      ctx,
      label,
      anchor,
      dctx.dims,
      labelOptions
    )
    placedAnchors.push(anchor)
    placedLayouts.push(layout)

    paintAboveOccluders(ctx, dctx, () => {
      ctx.save()
      ctx.globalAlpha *= opacity
      drawDistanceLabel(
        ctx,
        label,
        anchor,
        dctx.dims,
        dctx.animationMs ?? performance.now(),
        labelOptions
      )
      ctx.restore()
    })
  }
}
