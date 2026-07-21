import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import type { FreeFormEffect, Vec2Norm } from '../types'
import type { EffectDrawer } from './types'

/** Effect-shape entry point — wraps {@link strokeFreeForm}. */
export const drawFreeForm: EffectDrawer<FreeFormEffect> = (
  ctx,
  effect,
  dctx
) => {
  strokeFreeForm(
    ctx,
    effect.points,
    effect.color,
    effect.width,
    dctx.dims,
    dctx.reveal ?? 1
  )
}

/**
 * Draw a freehand polyline in normalized screen space. `reveal` follows the
 * same progressive appearance clock as a static arrow, measured by path length
 * so uneven pointer sampling does not change the reveal speed.
 */
export function strokeFreeForm(
  ctx: CanvasRenderingContext2D,
  points: readonly Vec2Norm[],
  color: string,
  width: number,
  dims: VideoOverlayDimensions,
  reveal = 1
): void {
  if (points.length < 2) return

  const segments: number[] = []
  let totalLength = 0
  for (let i = 1; i < points.length; i++) {
    const previous = points[i - 1]
    const current = points[i]
    if (!previous || !current) continue
    const length = Math.hypot(
      (current[0] - previous[0]) * dims.width,
      (current[1] - previous[1]) * dims.height
    )
    segments.push(length)
    totalLength += length
  }
  if (totalLength === 0) return

  const targetLength = totalLength * Math.min(Math.max(reveal, 0), 1)
  const first = points[0]
  if (!first || targetLength <= 0) return

  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  ctx.moveTo(first[0] * dims.width, first[1] * dims.height)

  let drawnLength = 0
  for (let i = 1; i < points.length; i++) {
    const previous = points[i - 1]
    const current = points[i]
    const segmentLength = segments[i - 1]
    if (!previous || !current || segmentLength === undefined) continue
    if (drawnLength + segmentLength <= targetLength) {
      ctx.lineTo(current[0] * dims.width, current[1] * dims.height)
      drawnLength += segmentLength
      continue
    }
    const remaining = targetLength - drawnLength
    const t = segmentLength > 0 ? remaining / segmentLength : 0
    ctx.lineTo(
      (previous[0] + (current[0] - previous[0]) * t) * dims.width,
      (previous[1] + (current[1] - previous[1]) * t) * dims.height
    )
    break
  }
  ctx.stroke()
  ctx.restore()
}
