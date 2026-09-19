import type { Detection } from '../types'
import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import { CLASS_STROKE } from './colors'

/** Debug bbox + track-id label, class-coloured. Leaves the context's state
 *  as it found it: it runs outside the per-effect save/restore, so its font,
 *  baseline and colours would otherwise carry into the rest of the frame. */
export function drawDetection(
  ctx: CanvasRenderingContext2D,
  det: Detection,
  dims: VideoOverlayDimensions
) {
  ctx.save()
  try {
    paintDetection(ctx, det, dims)
  } finally {
    ctx.restore()
  }
}

function paintDetection(
  ctx: CanvasRenderingContext2D,
  det: Detection,
  dims: VideoOverlayDimensions
) {
  const [nx, ny, nw, nh] = det.bbox
  const x = nx * dims.width
  const y = ny * dims.height
  const w = nw * dims.width
  const h = nh * dims.height

  ctx.lineWidth = 2
  ctx.strokeStyle = CLASS_STROKE[det.cls]
  ctx.strokeRect(x, y, w, h)

  if (det.trackId === undefined) return
  const label = `#${det.trackId}`
  ctx.font = 'bold 11px ui-sans-serif, system-ui, sans-serif'
  const metrics = ctx.measureText(label)
  const labelW = metrics.width + 8
  const labelH = 14
  ctx.fillStyle = CLASS_STROKE[det.cls]
  ctx.fillRect(x, y - labelH, labelW, labelH)
  ctx.fillStyle = 'rgba(0, 0, 0, 0.9)'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, x + 4, y - labelH / 2)
}
