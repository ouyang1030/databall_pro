import type { MagnifierEffect } from '../types'
import type { EffectDrawer } from './types'

/**
 * Circular loupe — clips to a circle at `effect.center` and
 * `drawImage`s the explicit per-frame source into it, sampling a window
 * `1/zoom` the size of the destination so content appears `zoom×`
 * larger.
 *
 * Skips rendering until the video has a non-zero intrinsic size — the
 * first few frames after `loadedmetadata` can fire with width=0.
 */
export const drawMagnifier: EffectDrawer<MagnifierEffect> = (
  ctx,
  effect,
  dctx
) => {
  const { sourceFrame, dims } = dctx
  if (!sourceFrame) return
  const intrinsicW = sourceFrame.width
  const intrinsicH = sourceFrame.height
  if (intrinsicW <= 0 || intrinsicH <= 0) return

  const cx = effect.center[0] * dims.width
  const cy = effect.center[1] * dims.height
  const minDim = Math.min(dims.width, dims.height)
  const r = Math.max(8, effect.radius * minDim)
  const zoom = Math.max(1, effect.zoom)

  // Source-rect size: the slice of source video we'll stretch into the
  // 2r×2r destination box.  Dividing by zoom shrinks the source, so the
  // same content covers more pixels = magnification.
  const scaleX = intrinsicW / dims.width
  const scaleY = intrinsicH / dims.height
  const dstSide = r * 2
  const srcW = (dstSide * scaleX) / zoom
  const srcH = (dstSide * scaleY) / zoom
  const srcX = cx * scaleX - srcW / 2
  const srcY = cy * scaleY - srcH / 2

  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.clip()
  ctx.drawImage(
    sourceFrame.image,
    srcX,
    srcY,
    srcW,
    srcH,
    cx - r,
    cy - r,
    dstSide,
    dstSide
  )
  ctx.restore()

  ctx.save()
  ctx.strokeStyle = effect.border
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.stroke()
  ctx.restore()
}
