import type { VideoOverlayDimensions } from '../components/VideoOverlay'

export interface BallTrailPoint {
  /** Frame timestamp in milliseconds. */
  tsMs: number
  /** Normalized [0,1] x coordinate of ball centre. */
  x: number
  /** Normalized [0,1] y coordinate of ball centre. */
  y: number
}

/** Duration of the trail in milliseconds — older points fade to transparent. */
export const BALL_TRAIL_DURATION_MS = 3000

/**
 * Polyline of the ball's last ~3 seconds. Width and alpha taper from head
 * (newest, opaque + thick) to tail (oldest, transparent + thin) so the
 * direction of motion reads instantly.
 */
export function drawBallTrail(
  ctx: CanvasRenderingContext2D,
  trail: readonly BallTrailPoint[],
  dims: VideoOverlayDimensions
) {
  if (trail.length < 2) return

  const head = trail[trail.length - 1]
  if (!head) return

  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  for (let i = 1; i < trail.length; i++) {
    const a = trail[i - 1]
    const b = trail[i]
    if (!a || !b) continue
    const age = head.tsMs - b.tsMs
    const t = Math.max(0, Math.min(1, 1 - age / BALL_TRAIL_DURATION_MS))
    ctx.strokeStyle = `rgba(253, 224, 71, ${t * 0.9})`
    ctx.lineWidth = 1 + t * 3
    ctx.beginPath()
    ctx.moveTo(a.x * dims.width, a.y * dims.height)
    ctx.lineTo(b.x * dims.width, b.y * dims.height)
    ctx.stroke()
  }
  ctx.restore()
}
