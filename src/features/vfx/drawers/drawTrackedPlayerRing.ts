import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import { withAlpha } from '../lib/hexColor'
import {
  easeOutCubic,
  phaseProgress,
  radarOrbitAngles,
} from '../lib/trackedPlayerRing'
import type { TrackedPlayerRingStyle, Vec2Norm } from '../types'
import { groundRingRadiusPx, RING_FORESHORTEN } from './groundRing'
import { setShadow } from './shadow'
import type { DrawContext } from './types'

const RING_VERTICAL_EXPANSION = 1.4
const SIDE_STREAK_HEIGHT_RADIUS = 2.2
const RADAR_SEGMENT_COUNT = 7

interface DrawTrackedPlayerRingBaseOptions {
  center: Vec2Norm
  color: string
  style: TrackedPlayerRingStyle
  /** Linear entrance fraction [0,1]. */
  entranceProgress?: number
  /** Elapsed source time. Static rings pass 0 and remain at a fixed phase. */
  motionMs?: number
}

export type DrawTrackedPlayerRingOptions = DrawTrackedPlayerRingBaseOptions &
  (
    | { radiusM: number; radiusPx?: never }
    | { radiusPx: number; radiusM?: never }
  )

/** Stable dispatcher: future ring styles share projection and call-site data. */
export function drawTrackedPlayerRing(
  ctx: CanvasRenderingContext2D,
  options: DrawTrackedPlayerRingOptions,
  dctx: DrawContext
): void {
  const rx =
    options.radiusPx ??
    groundRingRadiusPx(options.center, options.radiusM, dctx)
  const cx = options.center[0] * dctx.dims.width
  const cy = options.center[1] * dctx.dims.height
  const progress = Math.min(Math.max(options.entranceProgress ?? 1, 0), 1)

  switch (options.style) {
    case 'rise-shadow':
      drawRiseShadowRing(ctx, cx, cy, rx, options.color, progress, dctx.dims)
      return
    case 'radar-orbit':
      drawRadarOrbitRing(
        ctx,
        cx,
        cy,
        rx,
        options.color,
        progress,
        options.motionMs ?? 0,
        dctx.dims
      )
      return
  }
}

/**
 * Broadcast-style ground ring:
 * - a neutral/tinted shadow expands beneath the player's feet;
 * - two contour halves rise from a flattened ground line;
 * - short side streaks lift upward and disappear during the entrance.
 */
function drawRiseShadowRing(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  color: string,
  progress: number,
  dims: VideoOverlayDimensions
): void {
  const shadowProgress = easeOutCubic(phaseProgress(progress, 0, 0.42))
  const contourProgress = easeOutCubic(phaseProgress(progress, 0.08, 0.78))
  const streakProgress = easeOutCubic(phaseProgress(progress, 0.16, 0.82))
  const streakFade = 1 - easeOutCubic(phaseProgress(progress, 0.68, 1))
  const finalRy = rx * RING_FORESHORTEN * RING_VERTICAL_EXPANSION

  if (shadowProgress > 0) {
    const shadowRx = rx * (0.24 + shadowProgress * 0.62)
    const shadowRy = finalRy * (0.18 + shadowProgress * 0.56)
    const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, shadowRx)
    gradient.addColorStop(0, `rgba(9, 9, 11, ${0.38 * shadowProgress})`)
    gradient.addColorStop(0.62, withAlpha(color, 0.14 * shadowProgress))
    gradient.addColorStop(1, withAlpha(color, 0))

    ctx.save()
    ctx.beginPath()
    ctx.ellipse(cx, cy, shadowRx, shadowRy, 0, 0, Math.PI * 2)
    ctx.fillStyle = gradient
    ctx.fill()
    ctx.restore()
  }

  if (contourProgress > 0) {
    const ry = Math.max(0.5, finalRy * contourProgress)
    const sideGap = 0.08
    const lineWidth = Math.max(2, rx * 0.075)

    ctx.save()
    ctx.lineCap = 'round'
    setShadow(ctx, dims, {
      color: withAlpha(color, 0.5 * contourProgress),
      blur: 3 + 5 * contourProgress,
    })

    // Rear half: thinner and dimmer so the ellipse reads as lying on grass.
    ctx.beginPath()
    ctx.ellipse(cx, cy, rx, ry, 0, Math.PI + sideGap, Math.PI * 2 - sideGap)
    ctx.lineWidth = lineWidth * 0.72
    ctx.strokeStyle = withAlpha(color, 0.72 * contourProgress)
    ctx.stroke()

    // Front half: stronger lower contour, matching the reference silhouette.
    ctx.beginPath()
    ctx.ellipse(cx, cy, rx, ry, 0, sideGap, Math.PI - sideGap)
    ctx.lineWidth = lineWidth
    ctx.strokeStyle = withAlpha(color, contourProgress)
    ctx.stroke()
    ctx.restore()
  }

  if (streakProgress > 0 && streakFade > 0) {
    const height = rx * SIDE_STREAK_HEIGHT_RADIUS * streakProgress
    const baseY = cy - finalRy * 0.05
    const alpha = 0.58 * streakFade
    const lineWidth = Math.max(1, rx * 0.035)

    ctx.save()
    ctx.lineCap = 'round'
    for (const direction of [-1, 1] as const) {
      const x = cx + direction * rx * 0.78
      const gradient = ctx.createLinearGradient(x, baseY, x, baseY - height)
      gradient.addColorStop(0, withAlpha(color, alpha))
      gradient.addColorStop(1, withAlpha(color, 0))
      ctx.beginPath()
      ctx.moveTo(x, baseY)
      ctx.lineTo(x, baseY - height)
      ctx.lineWidth = lineWidth
      ctx.strokeStyle = gradient
      ctx.stroke()
    }
    ctx.restore()
  }
}

/**
 * Rotating radar marker:
 * - a forced-white gradient core sweeps clockwise around the player;
 * - a colour-controlled seven-segment rim turns clockwise at half its speed;
 * - both layers inherit the same ground-plane perspective as other styles.
 */
function drawRadarOrbitRing(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  color: string,
  progress: number,
  motionMs: number,
  dims: VideoOverlayDimensions
): void {
  const reveal = easeOutCubic(progress)
  if (reveal <= 0) return

  const scale = 0.56 + reveal * 0.44
  const rimRx = rx * scale
  const rimRy = rx * RING_FORESHORTEN * RING_VERTICAL_EXPANSION * scale
  const coreRx = rimRx * 0.62
  const coreRy = rimRy * 0.62
  const angles = radarOrbitAngles(motionMs)
  const coreSpan = Math.PI * 0.44
  const coreStart = angles.core - coreSpan
  const coreEnd = angles.core
  const coreGradient = ctx.createLinearGradient(
    cx + Math.cos(coreStart) * coreRx,
    cy + Math.sin(coreStart) * coreRy,
    cx + Math.cos(coreEnd) * coreRx,
    cy + Math.sin(coreEnd) * coreRy
  )
  coreGradient.addColorStop(0, `rgba(255, 255, 255, ${0.08 * reveal})`)
  coreGradient.addColorStop(0.72, `rgba(255, 255, 255, ${0.62 * reveal})`)
  coreGradient.addColorStop(1, `rgba(255, 255, 255, ${0.86 * reveal})`)

  ctx.save()
  ctx.beginPath()
  ctx.moveTo(cx, cy)
  ctx.ellipse(cx, cy, coreRx, coreRy, 0, coreStart, coreEnd)
  ctx.closePath()
  ctx.fillStyle = coreGradient
  setShadow(ctx, dims, {
    color: `rgba(255, 255, 255, ${0.28 * reveal})`,
    blur: 5,
  })
  ctx.fill()
  ctx.restore()

  const slot = (Math.PI * 2) / RADAR_SEGMENT_COUNT
  const segmentSpan = slot * 0.66
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineWidth = Math.max(3, rx * 0.13)
  ctx.strokeStyle = withAlpha(color, 0.98 * reveal)
  setShadow(ctx, dims, {
    color: withAlpha(color, 0.58 * reveal),
    blur: 4 + 5 * reveal,
  })
  for (let index = 0; index < RADAR_SEGMENT_COUNT; index++) {
    const start = angles.rim + index * slot
    ctx.beginPath()
    ctx.ellipse(cx, cy, rimRx, rimRy, 0, start, start + segmentSpan)
    ctx.stroke()
  }
  ctx.restore()
}
