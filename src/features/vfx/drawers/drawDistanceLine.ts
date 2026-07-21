import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import type { DistanceLineEffect, Vec2Norm } from '../types'
import { fieldMeterDistance, formatMeters } from '../lib/fieldDistance'
import { sourceDims, type EffectDrawer } from './types'

/** Default stroke when the effect didn't store its own colour — same green
 *  the auto-pair overlay uses, so manual and auto distance lines visually
 *  belong together. */
const DEFAULT_DISTANCE_STROKE = 'rgba(34, 197, 94, 0.9)'

/** Effect-shape entry point — wraps {@link strokeDistanceLine}. Labels the line
 *  with the real on-field distance when the clip is calibrated. */
export const drawDistanceLine: EffectDrawer<DistanceLineEffect> = (
  ctx,
  effect,
  dctx
) => {
  const meters = fieldMeterDistance(
    effect.a,
    effect.b,
    dctx.calibration,
    sourceDims(dctx)
  )
  strokeDistanceLine(
    ctx,
    effect.a,
    effect.b,
    dctx.dims,
    effect.color ?? DEFAULT_DISTANCE_STROKE,
    meters != null ? formatMeters(meters) : null,
    dctx.reveal ?? 1
  )
}

/**
 * Lower-level primitive: dashed connector between two normalized points with
 * endpoint dots — Metrica "Distance Indicator" style. Used both by the auto-pair
 * overlay (which has no effect record) and by the effect-shape drawer above.
 * `label` (e.g. "12.3 m") is drawn at the midpoint when supplied — callers pass
 * the calibrated on-field metres; without calibration there's no label (raw
 * pixel distance is meaningless under camera perspective).
 */
export function strokeDistanceLine(
  ctx: CanvasRenderingContext2D,
  a: Vec2Norm,
  b: Vec2Norm,
  dims: VideoOverlayDimensions,
  color: string = DEFAULT_DISTANCE_STROKE,
  label: string | null = null,
  reveal = 1
): void {
  const x1 = a[0] * dims.width
  const y1 = a[1] * dims.height
  const x2f = b[0] * dims.width
  const y2f = b[1] * dims.height
  // Progressive draw-in: grow the connector from a toward b; the moving dot
  // leads the tip. The metre label only appears once fully drawn.
  const p = Math.min(Math.max(reveal, 0), 1)
  const x2 = x1 + (x2f - x1) * p
  const y2 = y1 + (y2f - y1) * p

  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = 2
  ctx.setLineDash([6, 4])
  ctx.beginPath()
  ctx.moveTo(x1, y1)
  ctx.lineTo(x2, y2)
  ctx.stroke()
  // Endpoint dots for a clearer "from→to" read
  ctx.setLineDash([])
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.arc(x1, y1, 3, 0, Math.PI * 2)
  ctx.fill()
  ctx.beginPath()
  ctx.arc(x2, y2, 3, 0, Math.PI * 2)
  ctx.fill()

  // On-field distance label at the midpoint: dark halo + bright fill so the
  // number stays legible over grass or kit.
  if (label && p >= 1) {
    const mx = (x1 + x2) / 2
    const my = (y1 + y2) / 2
    const fontPx = Math.max(12, Math.round(dims.height * 0.022))
    ctx.font = `600 ${fontPx}px system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'bottom'
    ctx.lineJoin = 'round'
    ctx.lineWidth = 3
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.75)'
    ctx.strokeText(label, mx, my - 4)
    ctx.fillStyle = '#ffffff'
    ctx.fillText(label, mx, my - 4)
  }
  ctx.restore()
}
