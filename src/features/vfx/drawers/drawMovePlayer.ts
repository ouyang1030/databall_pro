import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import { getPlayerCutoutImage } from '../lib/playerCutout'
import type { ArrowEffect, MovePlayerEffect } from '../types'
import { drawArrow } from './drawArrow'
import type { EffectDrawer } from './types'

const MOVE_PLAYER_SHINE = {
  shape: 'circle',
  color: '#ffffff',
  scale: 0.52,
} as const
const MOVE_PLAYER_ARROW_SCALE = 0.8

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

/** Approximate the occupied player silhouette inside the padded stored crop. */
function movePlayerContentRect(
  effect: MovePlayerEffect,
  dims: VideoOverlayDimensions
): MovePlayerTargetRect {
  const crop = movePlayerTargetRect(effect, dims)
  return {
    x: crop.x + crop.w * 0.18,
    y: crop.y + crop.h * 0.12,
    w: crop.w * 0.64,
    h: crop.h * 0.82,
  }
}

/** First point where source→target enters the target player's content box. */
function segmentRectEntry(
  start: readonly [number, number],
  end: readonly [number, number],
  rect: MovePlayerTargetRect
): readonly [number, number] | null {
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  let enter = 0
  let exit = 1
  const clipAxis = (
    origin: number,
    delta: number,
    min: number,
    max: number
  ): boolean => {
    if (Math.abs(delta) < 1e-6) return origin >= min && origin <= max
    let near = (min - origin) / delta
    let far = (max - origin) / delta
    if (near > far) [near, far] = [far, near]
    enter = Math.max(enter, near)
    exit = Math.min(exit, far)
    return enter <= exit
  }
  if (!clipAxis(start[0], dx, rect.x, rect.x + rect.w)) return null
  if (!clipAxis(start[1], dy, rect.y, rect.y + rect.h)) return null
  if (enter < 0 || enter > 1) return null
  return [start[0] + dx * enter, start[1] + dy * enter]
}

/**
 * Arrow tip in canvas pixels. It stops just before the pasted player rather
 * than running underneath the cutout all the way to the stored feet anchor.
 */
export function movePlayerArrowTip(
  effect: MovePlayerEffect,
  dims: VideoOverlayDimensions
): readonly [number, number] {
  const start = [
    effect.source[0] * dims.width,
    effect.source[1] * dims.height,
  ] as const
  const target = [
    effect.target[0] * dims.width,
    effect.target[1] * dims.height,
  ] as const
  const entry = segmentRectEntry(
    start,
    target,
    movePlayerContentRect(effect, dims)
  )
  if (!entry) return target
  const dx = target[0] - start[0]
  const dy = target[1] - start[1]
  const length = Math.hypot(dx, dy)
  if (length < 1) return target
  const gap = Math.min(3, Math.max(1.5, effect.arrowWidth * 0.35))
  return [entry[0] - (dx / length) * gap, entry[1] - (dy / length) * gap]
}

/**
 * Transient Basic Arrow used by the Move Player composite. Keeping this as an
 * ArrowEffect makes Move Player inherit the same shaft, head, reveal and shine
 * rendering instead of maintaining a visually divergent arrow implementation.
 */
export function movePlayerArrowEffect(
  effect: MovePlayerEffect,
  dims: VideoOverlayDimensions
): ArrowEffect {
  const [tipX, tipY] = movePlayerArrowTip(effect, dims)
  return {
    id: `${effect.id}:arrow`,
    kind: 'arrow',
    start: effect.source,
    end: [tipX / dims.width, tipY / dims.height],
    color: effect.arrowColor,
    width: Math.max(2, effect.arrowWidth * MOVE_PLAYER_ARROW_SCALE),
    head: 'single',
    shine: MOVE_PLAYER_SHINE,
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
  drawArrow(ctx, movePlayerArrowEffect(effect, dims), dctx)

  const image = getPlayerCutoutImage(effect.cutoutDataUrl)
  if (!image) return
  const rect = movePlayerTargetRect(effect, dims)
  if (rect.w <= 0 || rect.h <= 0) return
  ctx.save()
  ctx.globalAlpha *= reveal
  // Preserve the original source-pixel edges. The backing canvas is already
  // DPR-scaled, so another smoothing pass only makes distant players softer.
  ctx.imageSmoothingEnabled = false
  ctx.filter = 'contrast(1.12) saturate(1.06)'
  ctx.drawImage(image, rect.x, rect.y, rect.w, rect.h)
  ctx.restore()
}
