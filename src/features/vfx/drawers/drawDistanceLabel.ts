import i18n from '@/i18n/config'

import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import { formatMeters } from '../lib/fieldDistance'

/** One complete left-to-right pill sweep. Kept brisk but not distracting. */
export const DISTANCE_LABEL_SHINE_PERIOD_MS = 1800

export interface DistanceLabelLayout {
  x: number
  y: number
  width: number
  height: number
  radius: number
  textX: number
  textY: number
}

export type MetricLabelPlacement = 'above' | 'center'

export interface DistanceLabelOptions {
  placement?: MetricLabelPlacement
  scale?: number
}

/** Dynamic player-follow labels stay legible without dominating the moving
 * geometry beneath them. Static labels retain the original 1× size. */
export const DYNAMIC_METRIC_LABEL_SCALE = 0.85

/** Deterministic looping phase shared by preview, paused holds and export. */
export function distanceLabelShinePhase(nowMs: number): number {
  const wrapped =
    ((nowMs % DISTANCE_LABEL_SHINE_PERIOD_MS) +
      DISTANCE_LABEL_SHINE_PERIOD_MS) %
    DISTANCE_LABEL_SHINE_PERIOD_MS
  return wrapped / DISTANCE_LABEL_SHINE_PERIOD_MS
}

/**
 * Place the pill above the path midpoint and clamp it inside the video frame.
 * Exported for focused geometry tests; drawing itself remains canvas-only.
 */
export function distanceLabelLayout(
  anchor: readonly [number, number],
  dims: VideoOverlayDimensions,
  textWidth: number,
  fontPx: number,
  placement: MetricLabelPlacement = 'above'
): DistanceLabelLayout {
  const padX = Math.max(7, fontPx * 0.48)
  const padY = Math.max(3, fontPx * 0.24)
  const width = textWidth + padX * 2
  const height = fontPx + padY * 2
  const margin = 4
  const gap = Math.max(6, fontPx * 0.38)
  const maxX = Math.max(margin, dims.width - width - margin)
  const maxY = Math.max(margin, dims.height - height - margin)
  const x = Math.min(Math.max(anchor[0] - width / 2, margin), maxX)
  const rawY =
    placement === 'center' ? anchor[1] - height / 2 : anchor[1] - gap - height
  const y = Math.min(Math.max(rawY, margin), maxY)
  return {
    x,
    y,
    width,
    height,
    radius: Math.min(height / 2, Math.max(6, fontPx * 0.42)),
    textX: x + width / 2,
    textY: y + height / 2,
  }
}

/** Shared font size for measurement and drawing. Scaling is applied before the
 * compact dynamic minimum so preview and export calculate identical pills. */
export function distanceLabelFontPx(
  dims: VideoOverlayDimensions,
  scale = 1
): number {
  const safeScale = Math.min(Math.max(scale, 0.5), 1.5)
  const minimum = safeScale < 1 ? 10 : 12
  return Math.max(minimum, Math.round(dims.height * 0.022 * safeScale))
}

/** Measure the exact rounded-pill layout without painting it. Collision layout
 * uses this instead of broad anchor thresholds. */
export function measureDistanceLabel(
  ctx: CanvasRenderingContext2D,
  label: string,
  anchor: readonly [number, number],
  dims: VideoOverlayDimensions,
  options: DistanceLabelOptions = {}
): DistanceLabelLayout {
  const fontPx = distanceLabelFontPx(dims, options.scale)
  ctx.save()
  ctx.font = `600 ${fontPx}px ui-sans-serif, system-ui, sans-serif`
  const textWidth = ctx.measureText(label).width
  ctx.restore()
  return distanceLabelLayout(anchor, dims, textWidth, fontPx, options.placement)
}

/** Locale-aware one-decimal measurement used by the three Basic arrows. */
export function formatDistanceLabel(meters: number): string {
  return formatMeters(meters, i18n.resolvedLanguage ?? i18n.language)
}

/**
 * Draw a compact broadcast-style distance pill with a clipped diagonal white
 * sweep. The animation is derived only from `animationMs`; no mutable state or
 * timers means paused preview and burn-in export render the same frame.
 */
export function drawDistanceLabel(
  ctx: CanvasRenderingContext2D,
  label: string,
  anchor: readonly [number, number],
  dims: VideoOverlayDimensions,
  animationMs: number,
  options: DistanceLabelOptions = {}
): void {
  const fontPx = distanceLabelFontPx(dims, options.scale)
  ctx.save()
  ctx.font = `600 ${fontPx}px ui-sans-serif, system-ui, sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const layout = measureDistanceLabel(ctx, label, anchor, dims, options)

  // Dark pill and soft lift from the grass.
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)'
  ctx.shadowBlur = Math.max(3, fontPx * 0.32)
  ctx.shadowOffsetY = Math.max(1, fontPx * 0.12)
  ctx.fillStyle = 'rgba(10, 10, 12, 0.92)'
  ctx.beginPath()
  ctx.roundRect(layout.x, layout.y, layout.width, layout.height, layout.radius)
  ctx.fill()
  ctx.shadowColor = 'transparent'
  ctx.shadowBlur = 0
  ctx.shadowOffsetY = 0

  // Clip the diagonal highlight to the rounded pill. The centre travels beyond
  // both edges so the sweep enters and exits cleanly rather than popping.
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(layout.x, layout.y, layout.width, layout.height, layout.radius)
  ctx.clip()
  const phase = distanceLabelShinePhase(animationMs)
  const band = Math.min(Math.max(layout.width * 0.16, 10), 22)
  const travel = layout.width + band * 4
  const centerX = layout.x - band * 2 + travel * phase
  const slant = layout.height * 0.55
  const gradient = ctx.createLinearGradient(
    centerX - band,
    0,
    centerX + band,
    0
  )
  gradient.addColorStop(0, 'rgba(255, 255, 255, 0)')
  gradient.addColorStop(0.5, 'rgba(255, 255, 255, 0.4)')
  gradient.addColorStop(1, 'rgba(255, 255, 255, 0)')
  ctx.fillStyle = gradient
  ctx.beginPath()
  ctx.moveTo(centerX - band, layout.y)
  ctx.lineTo(centerX + band, layout.y)
  ctx.lineTo(centerX + band - slant, layout.y + layout.height)
  ctx.lineTo(centerX - band - slant, layout.y + layout.height)
  ctx.closePath()
  ctx.fill()
  ctx.restore()

  // Text is always the top layer so the moving highlight never washes out the
  // measurement.
  ctx.fillStyle = '#ffffff'
  ctx.fillText(label, layout.textX, layout.textY)
  ctx.restore()
}
