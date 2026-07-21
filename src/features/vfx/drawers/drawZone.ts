import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import type { Vec2Norm, ZoneEffect } from '../types'
import { fieldMToCanvas, type Homography } from '../lib/projection'
import { sourceDims, type EffectDrawer } from './types'

export interface ZoneStroke {
  points: readonly Vec2Norm[]
  fill: string
  stroke: string
  strokeWidth: number
}

/**
 * Effect-shape entry point. When the zone carries grass-lock field coords
 * (`pointsField`) AND the clip is calibrated, project each vertex field→canvas
 * so the polygon stays glued to the same grass with correct perspective as the
 * camera pans. Otherwise draw the screen-space `points` (uncalibrated fallback).
 */
export const drawZone: EffectDrawer<ZoneEffect> = (ctx, effect, dctx) => {
  const src = sourceDims(dctx)
  if (effect.pointsField && dctx.calibration && src && src.width > 0) {
    const invH = dctx.calibration.inverseHomography as Homography
    const projected: Vec2Norm[] = []
    for (const m of effect.pointsField) {
      const c = fieldMToCanvas(m, invH, src, dctx.dims)
      if (!c) continue
      // strokeZone works in normalized space, so map canvas px back to [0,1].
      projected.push([c[0] / dctx.dims.width, c[1] / dctx.dims.height])
    }
    if (projected.length >= 3) {
      strokeZone(
        ctx,
        {
          points: projected,
          fill: effect.fill,
          stroke: effect.stroke,
          strokeWidth: effect.strokeWidth,
        },
        dctx.dims
      )
      return
    }
  }
  strokeZone(
    ctx,
    {
      points: effect.points,
      fill: effect.fill,
      stroke: effect.stroke,
      strokeWidth: effect.strokeWidth,
    },
    dctx.dims
  )
}

/**
 * Filled polygon for tactical area highlights (pressing zone, defensive
 * line, etc.). Fill is only drawn once the polygon has ≥ 3 vertices — the
 * in-progress draft has 1–2 points and shows as a stroked line / dot.
 */
export function strokeZone(
  ctx: CanvasRenderingContext2D,
  zone: ZoneStroke,
  dims: VideoOverlayDimensions
): void {
  if (zone.points.length === 0) return

  ctx.save()
  ctx.beginPath()
  for (let i = 0; i < zone.points.length; i++) {
    const point = zone.points[i]
    if (!point) continue
    const x = point[0] * dims.width
    const y = point[1] * dims.height
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }

  if (zone.points.length >= 3) {
    ctx.closePath()
    ctx.fillStyle = zone.fill
    ctx.fill()
  }

  ctx.strokeStyle = zone.stroke
  ctx.lineWidth = zone.strokeWidth
  ctx.lineJoin = 'round'
  ctx.stroke()
  ctx.restore()
}
