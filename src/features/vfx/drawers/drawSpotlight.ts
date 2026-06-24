import type { Detection } from '../types'
import type { VideoOverlayDimensions } from '../components/VideoOverlay'

const VEIL_ALPHA = 0.5

/**
 * Cinematic spotlight effect — darkens the entire frame with a translucent
 * veil, then punches soft radial holes where the spotlit players are.
 * Implemented with `destination-out` composition so the holes reveal the
 * raw video underneath the canvas.
 *
 * Whole-frame operation; call once per frame with all targets, not per-target.
 */
export function drawSpotlight(
  ctx: CanvasRenderingContext2D,
  targets: readonly Detection[],
  dims: VideoOverlayDimensions
) {
  if (targets.length === 0) return

  ctx.save()
  ctx.fillStyle = `rgba(0, 0, 0, ${VEIL_ALPHA})`
  ctx.fillRect(0, 0, dims.width, dims.height)

  ctx.globalCompositeOperation = 'destination-out'
  for (const det of targets) {
    if (det.cls === 'referee' || det.cls === 'ball') continue
    const [nx, ny, nw, nh] = det.bbox
    const cx = (nx + nw / 2) * dims.width
    const cy = (ny + nh / 2) * dims.height
    const r = Math.max(nw, nh) * Math.max(dims.width, dims.height) * 0.6

    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r)
    grad.addColorStop(0, 'rgba(0, 0, 0, 1)')
    grad.addColorStop(0.55, 'rgba(0, 0, 0, 1)')
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)')
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.arc(cx, cy, r, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}
