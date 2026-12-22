import type { TextEffect } from '../types'
import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import type { EffectDrawer } from './types'

const TEXT_PAD_X = 6
const TEXT_PAD_Y = 4
const TEXT_FONT_FAMILY = 'ui-sans-serif, system-ui, sans-serif'

/** Bounding box of a rendered text effect, in the units of the `dims` it was
 *  measured with. */
export interface TextBbox {
  x: number
  y: number
  w: number
  h: number
}

/**
 * Compute the CSS-pixel bbox of a TextEffect's translucent backdrop. Pure
 * function — uses the canvas only to call `measureText`. Used both by
 * {@link drawText} (for its own backdrop) and by hit-testing in the
 * selection layer.
 */
export function measureTextEffectBbox(
  ctx: CanvasRenderingContext2D,
  effect: TextEffect,
  dims: VideoOverlayDimensions
): TextBbox {
  ctx.save()
  ctx.font = `bold ${effect.fontSize}px ${TEXT_FONT_FAMILY}`
  const metrics = ctx.measureText(effect.text)
  ctx.restore()
  const w = metrics.width + TEXT_PAD_X * 2
  const h = effect.fontSize + TEXT_PAD_Y * 2
  const x = effect.pos[0] * dims.width - TEXT_PAD_X
  const y = effect.pos[1] * dims.height - h / 2
  return { x, y, w, h }
}

/**
 * Text label with a translucent dark backdrop so it stays readable over busy
 * video frames. The click point becomes the left-middle anchor of the text.
 */
export const drawText: EffectDrawer<TextEffect> = (ctx, effect, dctx) => {
  const { dims } = dctx
  const bbox = measureTextEffectBbox(ctx, effect, dims)

  ctx.save()
  ctx.font = `bold ${effect.fontSize}px ${TEXT_FONT_FAMILY}`
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'

  ctx.fillStyle = 'rgba(0, 0, 0, 0.55)'
  ctx.fillRect(bbox.x, bbox.y, bbox.w, bbox.h)

  ctx.fillStyle = effect.color
  ctx.fillText(
    effect.text,
    effect.pos[0] * dims.width,
    effect.pos[1] * dims.height
  )
  ctx.restore()
}
