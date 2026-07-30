import { colorWithAlpha, withAlpha } from '../lib/hexColor'
import { easeOutCubic } from '../lib/trackedPlayerRing'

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

/**
 * Spotlight column that grows from its overhead apex down to the player.
 * While moving, a soft colour front makes the reveal read as light rather
 * than a hard-clipped triangle; the front disappears at the completed state.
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
  }
): void {
  const geometry = spotlightBeamGeometry(
    options.cy,
    options.rx,
    options.beamHeight,
    options.entranceProgress
  )
  if (!geometry) return

  const { apexY, frontY, halfWidth, progress } = geometry
  const gradient = ctx.createLinearGradient(
    options.cx,
    apexY,
    options.cx,
    frontY
  )
  gradient.addColorStop(0, withAlpha(options.color, 0))
  if (progress >= 0.999) {
    // Preserve the settled beam's existing transparent-top / soft-base look.
    gradient.addColorStop(1, colorWithAlpha(options.color, 0.22))
  } else {
    gradient.addColorStop(0.72, colorWithAlpha(options.color, 0.12))
    gradient.addColorStop(0.9, colorWithAlpha(options.color, 0.28))
    gradient.addColorStop(1, withAlpha(options.color, 0))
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

  if (progress < 0.999 && halfWidth > 0.5) {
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
    ctx.shadowColor = colorWithAlpha(options.color, 0.25 * frontFade)
    ctx.shadowBlur = 6
    ctx.fill()
    ctx.restore()
  }
}
