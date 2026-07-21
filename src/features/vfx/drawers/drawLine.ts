import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import type { LineEffect, Vec2Norm } from '../types'
import type { EffectDrawer } from './types'

export interface LineStroke {
  start: Vec2Norm
  end: Vec2Norm
  color: string
  width: number
  style?: 'solid' | 'dashed'
}

/** Effect-shape entry point — wraps {@link strokeLine}. */
export const drawLine: EffectDrawer<LineEffect> = (ctx, effect, dctx) => {
  strokeLine(
    ctx,
    {
      start: effect.start,
      end: effect.end,
      color: effect.color,
      width: effect.width,
      style: effect.style,
    },
    dctx.dims,
    dctx.reveal ?? 1
  )
}

/**
 * Straight 2-point line in normalized space.  Arrow without the head —
 * use for tactical guides (offside cue, support lane), connector lines,
 * or any free-form annotation that doesn't need direction.
 */
export function strokeLine(
  ctx: CanvasRenderingContext2D,
  spec: LineStroke,
  dims: VideoOverlayDimensions,
  reveal = 1
): void {
  const x1 = spec.start[0] * dims.width
  const y1 = spec.start[1] * dims.height
  const x2f = spec.end[0] * dims.width
  const y2f = spec.end[1] * dims.height
  // Progressive draw-in: grow from start toward the end point.
  const p = Math.min(Math.max(reveal, 0), 1)
  const x2 = x1 + (x2f - x1) * p
  const y2 = y1 + (y2f - y1) * p

  ctx.save()
  ctx.strokeStyle = spec.color
  ctx.lineWidth = spec.width
  ctx.lineCap = 'round'
  if (spec.style === 'dashed') ctx.setLineDash([spec.width * 3, spec.width * 2])
  ctx.beginPath()
  ctx.moveTo(x1, y1)
  ctx.lineTo(x2, y2)
  ctx.stroke()
  ctx.restore()
}
