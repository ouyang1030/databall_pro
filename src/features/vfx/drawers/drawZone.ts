import i18n from '@/i18n/config'

import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import type { Vec2Norm, ZoneEffect, ZoneFillStyle } from '../types'
import { isDynamicEffect } from '../lib/effectClassify'
import { fieldMToCanvas, type Homography } from '../lib/projection'
import {
  closedDistanceSegments,
  drawSegmentDistanceLabels,
} from './drawSegmentDistanceLabels'
import { drawShineTrail, shinePhase } from './drawShine'
import { paintAboveOccluders } from './effectLayers'
import { sourceDims, type EffectDrawer, type GeometryContext } from './types'
import { feetOfTrack } from '../lib/trackAnchor'
import {
  fieldPolygonAreaM2,
  formatSquareMeters,
  zoneInteriorLabelPoint,
} from '../lib/zoneArea'
import {
  DYNAMIC_METRIC_LABEL_SCALE,
  drawDistanceLabel,
  measureDistanceLabel,
} from './drawDistanceLabel'
import { colorWithAlpha } from '../lib/hexColor'
import { TACTICAL_AREA_FILL_ALPHA } from '../lib/tacticalAreaStyle'
import { revealPolygonFromCenter } from './reveal'

export interface ZoneStroke {
  points: readonly Vec2Norm[]
  /** Optional transient fill geometry; border always uses `points`. */
  fillPoints?: readonly Vec2Norm[]
  fill: string
  fillStyle?: ZoneFillStyle
  stroke: string
  strokeWidth: number
}

export interface ZoneStripeRect {
  x: number
  y: number
  width: number
  height: number
}

export interface ResolvedZoneVertices {
  points: readonly Vec2Norm[]
  /** Closed fill opacity: all tracked vertices must be available. */
  opacity: number
}

/** Resolve grass-locked static points, then independently replace every bound
 * vertex with the exact-time feet of its player. */
export function resolveZoneVertices(
  effect: ZoneEffect,
  dctx: GeometryContext
): ResolvedZoneVertices {
  const src = sourceDims(dctx)
  let points: readonly Vec2Norm[] = effect.points
  if (effect.pointsField && dctx.calibration && src && src.width > 0) {
    const invH = dctx.calibration.inverseHomography as Homography
    const projected: Vec2Norm[] = []
    for (const m of effect.pointsField) {
      const c = fieldMToCanvas(m, invH, src, dctx.dims)
      if (!c) continue
      // strokeZone works in normalized space, so map canvas px back to [0,1].
      projected.push([c[0] / dctx.dims.width, c[1] / dctx.dims.height])
    }
    if (projected.length === effect.points.length) points = projected
  }

  if (
    !effect.pointTrackIds ||
    effect.pointTrackIds.length !== effect.points.length
  ) {
    return { points, opacity: 1 }
  }

  let opacity = 1
  const resolved = points.map((point, index): Vec2Norm => {
    const trackId = effect.pointTrackIds?.[index]
    if (trackId == null) return point
    if (dctx.trackAnchorAt) {
      const anchor = dctx.trackAnchorAt(trackId)
      opacity = Math.min(opacity, anchor?.opacity ?? 0)
      return anchor?.feet ?? point
    }
    const feet = feetOfTrack(dctx.detections, trackId)
    opacity = Math.min(opacity, feet ? 1 : 0)
    return feet ?? point
  })
  return { points: resolved, opacity }
}

type PixelPoint = readonly [x: number, y: number]

/** Clockwise screen-space perimeter with a deterministic top-most/left-most
 * start. Persisted vertex order remains untouched. */
export function clockwiseZonePerimeter(
  points: readonly Vec2Norm[],
  dims: VideoOverlayDimensions
): PixelPoint[] {
  if (points.length === 0) return []
  let pixels: PixelPoint[] = points.map(
    point => [point[0] * dims.width, point[1] * dims.height] as const
  )
  const twiceArea = pixels.reduce((sum, point, index) => {
    const next = pixels[(index + 1) % pixels.length]
    return next ? sum + point[0] * next[1] - next[0] * point[1] : sum
  }, 0)
  // In screen coordinates y grows downward, so positive signed area is
  // clockwise. Reverse only the ephemeral shine path when needed.
  if (twiceArea < 0) pixels = [...pixels].reverse()

  let startIndex = 0
  for (let index = 1; index < pixels.length; index++) {
    const point = pixels[index]
    const start = pixels[startIndex]
    if (
      point &&
      start &&
      (point[1] < start[1] || (point[1] === start[1] && point[0] < start[0]))
    ) {
      startIndex = index
    }
  }
  return [...pixels.slice(startIndex), ...pixels.slice(0, startIndex)]
}

/** Clockwise directed edges. Every edge gets its own simultaneous Shine, so a
 * triangle emits three highlights from its three vertices. */
export function clockwiseZoneEdges(
  points: readonly Vec2Norm[],
  dims: VideoOverlayDimensions
): readonly (readonly [PixelPoint, PixelPoint])[] {
  const perimeter = clockwiseZonePerimeter(points, dims)
  return perimeter.map((point, index) => [
    point,
    perimeter[(index + 1) % perimeter.length] ?? point,
  ])
}

export const drawZone: EffectDrawer<ZoneEffect> = (ctx, effect, dctx) => {
  const { points, opacity } = resolveZoneVertices(effect, dctx)
  if (opacity <= 0) return
  ctx.save()
  ctx.globalAlpha *= opacity
  strokeZone(
    ctx,
    {
      points,
      fillPoints: revealPolygonFromCenter(points, dctx.reveal ?? 1),
      fill: colorWithAlpha(effect.color, TACTICAL_AREA_FILL_ALPHA),
      fillStyle: effect.fillStyle ?? 'solid',
      stroke: effect.stroke,
      strokeWidth: effect.strokeWidth,
    },
    dctx.dims
  )

  if (points.length >= 3) {
    const phase = shinePhase(dctx.animationMs ?? performance.now())
    for (const [start, end] of clockwiseZoneEdges(points, dctx.dims)) {
      drawShineTrail(
        ctx,
        t => [
          start[0] + (end[0] - start[0]) * t,
          start[1] + (end[1] - start[1]) * t,
        ],
        phase,
        {
          shape: 'circle',
          color: effect.shineColor ?? '#ffffff',
          scale: 0.75,
        },
        effect.strokeWidth,
        dctx.dims
      )
    }
    const areaM2 = effect.showArea
      ? fieldPolygonAreaM2(points, dctx.calibration, sourceDims(dctx))
      : null
    const areaPoint = areaM2 == null ? null : zoneInteriorLabelPoint(points)
    const areaAnchor: [number, number] | null = areaPoint
      ? [areaPoint[0] * dctx.dims.width, areaPoint[1] * dctx.dims.height]
      : null
    const labelScale = isDynamicEffect(effect) ? DYNAMIC_METRIC_LABEL_SCALE : 1
    const areaLabel =
      areaM2 == null
        ? null
        : formatSquareMeters(areaM2, i18n.resolvedLanguage ?? i18n.language)
    const areaLabelOptions = {
      placement: 'center',
      scale: labelScale,
    } as const
    const areaLayout =
      areaLabel && areaAnchor
        ? measureDistanceLabel(
            ctx,
            areaLabel,
            areaAnchor,
            dctx.dims,
            areaLabelOptions
          )
        : null
    if (effect.showDistance) {
      drawSegmentDistanceLabels(
        ctx,
        closedDistanceSegments(points, dctx.dims),
        dctx,
        {
          labelScale,
          reservedLayouts: areaLayout ? [areaLayout] : [],
        }
      )
    }
    if (areaLabel && areaAnchor) {
      paintAboveOccluders(ctx, dctx, () =>
        drawDistanceLabel(
          ctx,
          areaLabel,
          areaAnchor,
          dctx.dims,
          dctx.animationMs ?? performance.now(),
          areaLabelOptions
        )
      )
    }
  }
  ctx.restore()
}

/** Screen-space coloured halves of an alternating vertical stripe pattern.
 * The untouched halves remain transparent so the video shows through. */
export function zoneStripeRects(
  points: readonly Vec2Norm[],
  dims: VideoOverlayDimensions
): ZoneStripeRect[] {
  if (points.length < 3) return []

  const pixels = points.map(
    point => [point[0] * dims.width, point[1] * dims.height] as const
  )
  const minX = Math.min(...pixels.map(point => point[0]))
  const maxX = Math.max(...pixels.map(point => point[0]))
  const minY = Math.min(...pixels.map(point => point[1]))
  const maxY = Math.max(...pixels.map(point => point[1]))
  if (maxX <= minX || maxY <= minY) return []

  const bandWidth = Math.max(12, Math.min(24, dims.width * 0.02))
  const pairWidth = bandWidth * 2
  const firstBandX = Math.floor(minX / pairWidth) * pairWidth
  const rects: ZoneStripeRect[] = []
  for (let x = firstBandX; x < maxX; x += pairWidth) {
    const left = Math.max(x, minX)
    const right = Math.min(x + bandWidth, maxX)
    if (right > left) {
      rects.push({
        x: left,
        y: minY,
        width: right - left,
        height: maxY - minY,
      })
    }
  }
  return rects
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
  const fillPoints = zone.fillPoints ?? zone.points
  if (fillPoints.length >= 3) {
    ctx.save()
    if (fillPoints !== zone.points) {
      traceZonePath(ctx, zone.points, dims, true)
      ctx.clip()
    }
    traceZonePath(ctx, fillPoints, dims, true)
    ctx.fillStyle = zone.fill
    if ((zone.fillStyle ?? 'solid') === 'striped') {
      ctx.clip()
      for (const rect of zoneStripeRects(fillPoints, dims)) {
        ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
      }
    } else {
      ctx.fill()
    }
    ctx.restore()
  }

  traceZonePath(ctx, zone.points, dims, zone.points.length >= 3)
  ctx.strokeStyle = zone.stroke
  ctx.lineWidth = zone.strokeWidth
  ctx.lineJoin = 'round'
  ctx.stroke()
  ctx.restore()
}

/** Trace a normalized polygon as the current canvas path. */
export function traceZonePath(
  ctx: CanvasRenderingContext2D,
  points: readonly Vec2Norm[],
  dims: VideoOverlayDimensions,
  close: boolean
): void {
  ctx.beginPath()
  for (let i = 0; i < points.length; i++) {
    const point = points[i]
    if (!point) continue
    const x = point[0] * dims.width
    const y = point[1] * dims.height
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  if (close) ctx.closePath()
}
