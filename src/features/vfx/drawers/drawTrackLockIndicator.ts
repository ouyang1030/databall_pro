import type { VfxEffect } from '../types'
import { feetOfTrack } from '../lib/trackAnchor'
import type { DrawContext } from './types'

export const TRACK_LOCK_DOT_RADIUS_PX = 4.5

/** All player tracks represented by one selected effect. Timer's dynamic clock
 * is deliberately absent: this is only player-follow feedback. */
export function boundTrackIds(effect: VfxEffect): number[] {
  const ids: number[] = []
  if (effect.kind === 'manMark') {
    if (effect.tracking !== false) {
      ids.push(effect.defenderTrackId, effect.attackerTrackId)
    }
  } else if (effect.kind === 'linkedRings' || effect.kind === 'formationArea') {
    for (const node of effect.nodes) {
      if (node.trackId !== undefined) ids.push(node.trackId)
    }
  } else if (effect.kind === 'zone' && effect.pointTrackIds) {
    for (const trackId of effect.pointTrackIds) {
      if (trackId !== null) ids.push(trackId)
    }
  } else if (effect.trackId !== undefined) {
    ids.push(effect.trackId)
  }
  return [...new Set(ids)]
}

/** Editor-only confirmation dots at the exact resolved feet of every player
 * bound to the selected effect. The caller excludes export. */
export function drawTrackLockIndicators(
  ctx: CanvasRenderingContext2D,
  effect: VfxEffect,
  dctx: DrawContext
): void {
  for (const trackId of boundTrackIds(effect)) {
    const anchor = dctx.trackAnchorAt?.(trackId)
    const feet = dctx.trackAnchorAt
      ? (anchor?.feet ?? null)
      : feetOfTrack(dctx.detections, trackId)
    const opacity = dctx.trackAnchorAt ? (anchor?.opacity ?? 0) : feet ? 1 : 0
    if (!feet || opacity <= 0) continue

    const x = feet[0] * dctx.dims.width
    const y = feet[1] * dctx.dims.height
    ctx.save()
    ctx.globalAlpha *= opacity
    ctx.shadowColor = 'rgba(0, 0, 0, 0.75)'
    ctx.shadowBlur = 3
    ctx.fillStyle = '#ffffff'
    ctx.strokeStyle = 'rgba(9, 9, 11, 0.95)'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.arc(x, y, TRACK_LOCK_DOT_RADIUS_PX, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
    ctx.restore()
  }
}
