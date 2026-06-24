import type { ArrowEffect, ArrowStyle } from '../types'
import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import { interpolateArrowAt } from '../lib/interpolation'
import type { EffectDrawer } from './types'

const ARROW_HEAD_ANGLE = Math.PI / 7
/** Curved bow magnitude as a fraction of shaft length (perpendicular offset). */
const CURVE_BOW = 0.18

/**
 * Primitive params understood by the actual stroke pipeline.  Used
 * internally by `drawArrow` (effect path) and by callers that want to
 * stroke an arrow without first having a full `ArrowEffect` — most
 * notably the live preview overlay during a drag.
 */
export interface ArrowStroke {
  start: readonly [number, number]
  end: readonly [number, number]
  color: string
  width: number
  /** Defaults to 'straight' so old persisted arrows render unchanged. */
  style?: ArrowStyle
}

/**
 * Effect-shape drawer entry point.  Internally interpolates `keyframes`
 * (if any) at `dctx.currentMs` so callers don't have to know about the
 * keyframe vocabulary.
 */
export const drawArrow: EffectDrawer<ArrowEffect> = (ctx, effect, dctx) => {
  const { start, end } = interpolateArrowAt(effect, dctx.currentMs)
  strokeArrow(
    ctx,
    {
      start,
      end,
      color: effect.color,
      width: effect.width,
      style: effect.style,
    },
    dctx.dims
  )
}

/**
 * Lower-level stroke used by previews and by `drawArrow`.  Lives at
 * the same level as the effect drawer so call sites that don't have a
 * full effect (live drag preview, burn-in export overrides) can still
 * share the same rendering pipeline.
 */
export function strokeArrow(
  ctx: CanvasRenderingContext2D,
  arrow: ArrowStroke,
  dims: VideoOverlayDimensions
): void {
  const x1 = arrow.start[0] * dims.width
  const y1 = arrow.start[1] * dims.height
  const x2 = arrow.end[0] * dims.width
  const y2 = arrow.end[1] * dims.height

  const dx = x2 - x1
  const dy = y2 - y1
  const len = Math.hypot(dx, dy)
  if (len < 1) return

  const style: ArrowStyle = arrow.style ?? 'straight'
  const headLen = Math.min(arrow.width * 4 + 6, len * 0.6)

  ctx.save()
  ctx.strokeStyle = arrow.color
  ctx.fillStyle = arrow.color
  ctx.lineWidth = arrow.width
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  if (style === 'curved') {
    drawCurvedShaft(ctx, x1, y1, x2, y2, dx, dy, len, headLen)
    // Tangent at the endpoint points roughly along (end - control). For a
    // symmetric bow, the tangent angle at `end` ≈ direction from control to
    // end. We approximate using the straight-line angle for the head — looks
    // close enough at typical bows.
    drawArrowHead(ctx, x2, y2, Math.atan2(dy, dx), headLen)
  } else {
    if (style === 'dashed') {
      ctx.setLineDash([
        Math.max(4, arrow.width * 2),
        Math.max(3, arrow.width * 1.6),
      ])
    }
    const shaftBack = headLen * 0.55
    const sx = x2 - (dx / len) * shaftBack
    const sy = y2 - (dy / len) * shaftBack
    // Pull the shaft IN from both ends when double-headed so heads sit cleanly.
    const sx1 = style === 'double' ? x1 + (dx / len) * shaftBack : x1
    const sy1 = style === 'double' ? y1 + (dy / len) * shaftBack : y1
    ctx.beginPath()
    ctx.moveTo(sx1, sy1)
    ctx.lineTo(sx, sy)
    ctx.stroke()
    ctx.setLineDash([])

    const angle = Math.atan2(dy, dx)
    drawArrowHead(ctx, x2, y2, angle, headLen)
    if (style === 'double') {
      drawArrowHead(ctx, x1, y1, angle + Math.PI, headLen)
    }
  }
  ctx.restore()
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  headLen: number
) {
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(
    x - headLen * Math.cos(angle - ARROW_HEAD_ANGLE),
    y - headLen * Math.sin(angle - ARROW_HEAD_ANGLE)
  )
  ctx.lineTo(
    x - headLen * Math.cos(angle + ARROW_HEAD_ANGLE),
    y - headLen * Math.sin(angle + ARROW_HEAD_ANGLE)
  )
  ctx.closePath()
  ctx.fill()
}

function drawCurvedShaft(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  dx: number,
  dy: number,
  len: number,
  headLen: number
) {
  // Perpendicular unit vector — bows the curve consistently to one side
  // (right of the start→end direction).
  const px = -dy / len
  const py = dx / len
  const bow = len * CURVE_BOW
  const midX = (x1 + x2) / 2 + px * bow
  const midY = (y1 + y2) / 2 + py * bow

  // Stop short of the endpoint so the arrowhead fits cleanly.
  const shaftBack = headLen * 0.55
  const ex = x2 - (dx / len) * shaftBack
  const ey = y2 - (dy / len) * shaftBack

  ctx.beginPath()
  ctx.moveTo(x1, y1)
  ctx.quadraticCurveTo(midX, midY, ex, ey)
  ctx.stroke()
}
