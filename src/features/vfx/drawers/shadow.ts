import type { VideoOverlayDimensions } from '../components/VideoOverlay'

export interface CanvasShadow {
  color: string
  blur: number
  offsetX?: number
  offsetY?: number
}

/** Shadow sizes are in half drawing units: they were tuned by eye on 2×
 *  displays, where a canvas shadow pixel is half a CSS pixel. */
const SHADOW_UNIT = 0.5

/**
 * Set a shadow that keeps its size relative to the drawing.
 *
 * Canvas measures shadows in backing-store pixels and leaves them out of the
 * transform, so the scale that enlarges a stroke for a 4K export did not
 * enlarge its shadow. `dims.dpr` is that scale.
 */
export function setShadow(
  ctx: CanvasRenderingContext2D,
  dims: Pick<VideoOverlayDimensions, 'dpr'>,
  { color, blur, offsetX = 0, offsetY = 0 }: CanvasShadow
): void {
  const unit = dims.dpr * SHADOW_UNIT
  ctx.shadowColor = color
  ctx.shadowBlur = blur * unit
  ctx.shadowOffsetX = offsetX * unit
  ctx.shadowOffsetY = offsetY * unit
}

export function clearShadow(ctx: CanvasRenderingContext2D): void {
  ctx.shadowColor = 'transparent'
  ctx.shadowBlur = 0
  ctx.shadowOffsetX = 0
  ctx.shadowOffsetY = 0
}
