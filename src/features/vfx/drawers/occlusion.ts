import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import type { Detection } from '../types'

/**
 * Occlusion pass: erase the canvas (via `destination-out`) where players and
 * the ball are, so the video beneath shows through and they appear IN FRONT
 * of any ground effect drawn under them. Because the overlay canvas sits over
 * the `<video>`, erasing a region reveals the real player pixels — no
 * re-compositing needed. Called after the ground effects and before the
 * floating annotations, so only the on-grass effects are occluded.
 *
 * Without a per-pixel segmentation mask we approximate each occluder with a
 * feathered ellipse inscribed in its detection box — a person-ish / ball-ish
 * silhouette whose soft edge blends the effect into the player rather than
 * cutting a hard hole.
 */
export function punchOutOccluders(
  ctx: CanvasRenderingContext2D,
  detections: readonly Detection[],
  dims: VideoOverlayDimensions
): void {
  const occluders = detections.filter(
    d => d.cls === 'player' || d.cls === 'goalkeeper' || d.cls === 'ball'
  )
  if (occluders.length === 0) return

  ctx.save()
  ctx.globalCompositeOperation = 'destination-out'
  for (const d of occluders) {
    const [bx, by, bw, bh] = d.bbox
    const isBall = d.cls === 'ball'
    const cx = (bx + bw / 2) * dims.width
    const cy = (by + bh / 2) * dims.height
    // The ball is small — cover it a touch beyond its box; players hug the box
    // a bit tighter horizontally (the box corners are usually grass).
    const rx = (bw / 2) * dims.width * (isBall ? 1.35 : 0.92)
    const ry = (bh / 2) * dims.height * (isBall ? 1.35 : 1.0)
    if (rx <= 0.5 || ry <= 0.5) continue

    ctx.save()
    ctx.translate(cx, cy)
    ctx.scale(rx, ry)
    // Unit circle in the scaled space → an ellipse; feathered so the erase is
    // full in the body core and softens at the silhouette edge.
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
    grad.addColorStop(0, 'rgba(0, 0, 0, 1)')
    grad.addColorStop(0.72, 'rgba(0, 0, 0, 1)')
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)')
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.arc(0, 0, 1, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  }
  ctx.restore()
}
