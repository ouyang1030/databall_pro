import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import { formatTimerMs, timerElapsedAt } from '../lib/timerTime'
import type { TimerEffect } from '../types'
import type { EffectDrawer } from './types'
import type { TextBbox } from './drawText'

const TIMER_PAD_X = 8
const TIMER_PAD_Y = 5
const TIMER_FONT_FAMILY = 'ui-monospace, SFMono-Regular, Menlo, monospace'

export function measureTimerEffectBbox(
  ctx: CanvasRenderingContext2D,
  effect: TimerEffect,
  dims: VideoOverlayDimensions,
  currentMs: number
): TextBbox {
  const label = formatTimerMs(timerElapsedAt(effect, currentMs))
  ctx.save()
  ctx.font = `700 ${effect.fontSize}px ${TIMER_FONT_FAMILY}`
  const metrics = ctx.measureText(label)
  ctx.restore()
  const w = metrics.width + TIMER_PAD_X * 2
  const h = effect.fontSize + TIMER_PAD_Y * 2
  return {
    x: effect.pos[0] * dims.width - TIMER_PAD_X,
    y: effect.pos[1] * dims.height - h / 2,
    w,
    h,
  }
}

/** Source-time stopwatch with a compact dark broadcast-style backing. */
export const drawTimer: EffectDrawer<TimerEffect> = (ctx, effect, dctx) => {
  const label = formatTimerMs(timerElapsedAt(effect, dctx.currentMs))
  const bbox = measureTimerEffectBbox(ctx, effect, dctx.dims, dctx.currentMs)

  ctx.save()
  ctx.globalAlpha *= dctx.reveal ?? 1
  ctx.font = `700 ${effect.fontSize}px ${TIMER_FONT_FAMILY}`
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.fillStyle = 'rgba(0, 0, 0, 0.72)'
  ctx.fillRect(bbox.x, bbox.y, bbox.w, bbox.h)
  ctx.fillStyle = effect.color
  ctx.fillText(
    label,
    effect.pos[0] * dctx.dims.width,
    effect.pos[1] * dctx.dims.height
  )
  ctx.restore()
}
