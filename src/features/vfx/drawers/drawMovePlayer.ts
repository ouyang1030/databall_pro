import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import { getPlayerCutoutImage } from '../lib/playerCutout'
import type { MovePlayerEffect } from '../types'
import { strokeArrow } from './drawArrow'
import { drawShineTrail, shinePhase } from './drawShine'
import type { EffectDrawer } from './types'

export interface MovePlayerTargetRect {
  x: number
  y: number
  w: number
  h: number
}

/** Pixel rectangle placing the stored crop so its captured feet land at target. */
export function movePlayerTargetRect(
  effect: MovePlayerEffect,
  dims: VideoOverlayDimensions
): MovePlayerTargetRect {
  const w = effect.cutoutSize[0] * dims.width
  const h = effect.cutoutSize[1] * dims.height
  const targetX = effect.target[0] * dims.width
  const targetY = effect.target[1] * dims.height
  return {
    x: targetX - effect.cutoutAnchor[0] * w,
    y: targetY - effect.cutoutAnchor[1] * h,
    w,
    h,
  }
}

/** Static player cutout at the proposed position plus source→target arrow. */
export const drawMovePlayer: EffectDrawer<MovePlayerEffect> = (
  ctx,
  effect,
  dctx
) => {
  const { dims } = dctx
  const reveal = dctx.reveal ?? 1
  strokeArrow(
    ctx,
    {
      start: effect.source,
      end: effect.target,
      color: effect.arrowColor,
      width: effect.arrowWidth,
      head: 'single',
    },
    dims,
    reveal
  )

  if (reveal >= 1) {
    const x1 = effect.source[0] * dims.width
    const y1 = effect.source[1] * dims.height
    const x2 = effect.target[0] * dims.width
    const y2 = effect.target[1] * dims.height
    drawShineTrail(
      ctx,
      progress => [x1 + (x2 - x1) * progress, y1 + (y2 - y1) * progress],
      shinePhase(dctx.animationMs ?? performance.now()),
      { shape: 'circle', color: '#ffffff' },
      effect.arrowWidth
    )
  }

  const image = getPlayerCutoutImage(effect.cutoutDataUrl)
  if (!image) return
  const rect = movePlayerTargetRect(effect, dims)
  if (rect.w <= 0 || rect.h <= 0) return
  ctx.save()
  ctx.globalAlpha *= reveal
  ctx.fillStyle = 'rgba(0, 0, 0, 0.3)'
  ctx.beginPath()
  ctx.ellipse(
    effect.target[0] * dims.width,
    effect.target[1] * dims.height + Math.max(1, rect.h * 0.01),
    Math.max(2, rect.w * 0.24),
    Math.max(1, rect.h * 0.018),
    0,
    0,
    Math.PI * 2
  )
  ctx.fill()
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)'
  ctx.shadowBlur = Math.max(2, Math.min(6, rect.w * 0.08))
  ctx.shadowOffsetY = Math.max(1, rect.h * 0.012)
  ctx.drawImage(image, rect.x, rect.y, rect.w, rect.h)
  ctx.restore()
}
