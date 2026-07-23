import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import type { Vec2Norm } from '../types'
import {
  OUTLINE_COLOR,
  OUTLINE_DASH,
  OUTLINE_LINE_WIDTH,
  OUTLINE_PAD_PX,
} from './selectionStyle'

/**
 * Draw the standard bounding-box selection outline around a 2-point
 * effect (Arrow3d / other two-point pitch tools). Pulled out because multiple
 * descriptors would otherwise repeat the same 10 lines of canvas
 * setup verbatim — drift between them would read as "Arrow3d
 * selection looks different than Line selection" to users.
 */
export function strokeTwoPointSelection(
  ctx: CanvasRenderingContext2D,
  a: Vec2Norm,
  b: Vec2Norm,
  dims: VideoOverlayDimensions
): void {
  const x1 = a[0] * dims.width
  const y1 = a[1] * dims.height
  const x2 = b[0] * dims.width
  const y2 = b[1] * dims.height
  const pad = OUTLINE_PAD_PX

  ctx.save()
  ctx.strokeStyle = OUTLINE_COLOR
  ctx.lineWidth = OUTLINE_LINE_WIDTH
  ctx.setLineDash([...OUTLINE_DASH])
  ctx.strokeRect(
    Math.min(x1, x2) - pad,
    Math.min(y1, y2) - pad,
    Math.abs(x2 - x1) + pad * 2,
    Math.abs(y2 - y1) + pad * 2
  )
  ctx.restore()
}
