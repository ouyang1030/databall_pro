import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import { colorWithAlpha, withAlpha } from '../lib/hexColor'
import { easeOutCubic, phaseProgress } from '../lib/trackedPlayerRing'
import { setShadow } from './shadow'

export interface SpotlightBeamGeometry {
  apexY: number
  frontY: number
  halfWidth: number
  progress: number
}

/** Growing beam geometry in canvas pixels. */
export function spotlightBeamGeometry(
  cy: number,
  rx: number,
  beamHeight: number,
  entranceProgress: number
): SpotlightBeamGeometry | null {
  const linear = Math.min(Math.max(entranceProgress, 0), 1)
  if (linear <= 0) return null
  const progress = easeOutCubic(linear)
  const apexY = cy - beamHeight
  return {
    apexY,
    frontY: apexY + beamHeight * progress,
    halfWidth: rx * progress,
    progress,
  }
}

/** Alpha at the foot of the finished beam, rising evenly from 0 at its apex. */
const SETTLED_BASE_ALPHA = 0.22

/** The growing beam's alpha at three depths: light gathers just behind the
 *  moving front, and nothing shows past it. */
const MOVING_FRONT_STOPS = [
  [0.72, 0.12],
  [0.9, 0.28],
  [1, 0],
] as const

/** Entrance fraction from which the moving front fades into the settled beam. */
const SETTLE_START = 0.5

/**
 * Spotlight column that grows from its overhead apex down to the player.
 * While moving, a soft colour front makes the reveal read as light rather
 * than a hard-clipped triangle; over the second half of the entrance the front
 * fades and the gradient turns into the settled beam's, so nothing changes
 * brightness in one step when it finishes.
 */
export function drawSpotlightBeam(
  ctx: CanvasRenderingContext2D,
  options: {
    cx: number
    cy: number
    rx: number
    beamHeight: number
    color: string
    entranceProgress: number
  },
  dims: VideoOverlayDimensions
): void {
  const geometry = spotlightBeamGeometry(
    options.cy,
    options.rx,
    options.beamHeight,
    options.entranceProgress
  )
  if (!geometry) return

  const { apexY, frontY, halfWidth, progress } = geometry
  const settled = phaseProgress(options.entranceProgress, SETTLE_START, 1)
  const gradient = ctx.createLinearGradient(
    options.cx,
    apexY,
    options.cx,
    frontY
  )
  gradient.addColorStop(0, withAlpha(options.color, 0))
  for (const [depth, movingAlpha] of MOVING_FRONT_STOPS) {
    const settledAlpha = SETTLED_BASE_ALPHA * depth
    gradient.addColorStop(
      depth,
      withAlpha(
        options.color,
        movingAlpha + (settledAlpha - movingAlpha) * settled
      )
    )
  }

  ctx.save()
  ctx.fillStyle = gradient
  ctx.beginPath()
  ctx.moveTo(options.cx, apexY)
  ctx.lineTo(options.cx + halfWidth, frontY)
  ctx.lineTo(options.cx - halfWidth, frontY)
  ctx.closePath()
  ctx.fill()
  ctx.restore()

  if (settled < 1 && halfWidth > 0.5) {
    const frontFade = 1 - progress
    const frontGradient = ctx.createRadialGradient(
      options.cx,
      frontY,
      0,
      options.cx,
      frontY,
      halfWidth
    )
    frontGradient.addColorStop(
      0,
      colorWithAlpha(options.color, 0.2 + 0.16 * frontFade)
    )
    frontGradient.addColorStop(1, withAlpha(options.color, 0))

    ctx.save()
    ctx.globalAlpha *= 1 - settled
    ctx.beginPath()
    ctx.ellipse(
      options.cx,
      frontY,
      halfWidth,
      Math.max(1, options.rx * 0.1),
      0,
      0,
      Math.PI * 2
    )
    ctx.fillStyle = frontGradient
    setShadow(ctx, dims, {
      color: colorWithAlpha(options.color, 0.25 * frontFade),
      blur: 6,
    })
    ctx.fill()
    ctx.restore()
  }
}
