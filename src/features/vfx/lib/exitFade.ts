import type { HoldSegment, VfxEffect } from '../types'
import { isEffectVisibleInPresentation, sourceToPres } from './presentationTime'

/** How long drawings take to leave the screen. */
export const EXIT_FADE_MS = 250

/** When an effect is on screen, in presentation ms. `hold` is its freeze while
 *  that one shows it. */
function stay(
  effect: VfxEffect,
  hold: HoldSegment | null,
  holds: readonly HoldSegment[]
): { from: number; until: number } | null {
  if (hold && !isEffectVisibleInPresentation(effect, hold.sourceMs, null)) {
    const from = sourceToPres(hold.sourceMs, holds)
    return { from, until: from + hold.holdDurationMs }
  }
  if (effect.endMs === undefined) return null
  return {
    from: sourceToPres(effect.startMs ?? 0, holds),
    until: sourceToPres(effect.endMs, holds),
  }
}

/**
 * Opacity of an effect that is about to leave: with the freeze it exists for, or
 * at the end of its time. It used to be gone on the very next frame. A short
 * stay spends at most a quarter of itself on the fade.
 */
export function exitAlpha(
  effect: VfxEffect,
  hold: HoldSegment | null,
  holds: readonly HoldSegment[],
  presentationMs: number
): number {
  const shown = stay(effect, hold, holds)
  if (!shown) return 1
  const fadeMs = Math.min(EXIT_FADE_MS, (shown.until - shown.from) / 4)
  if (!(fadeMs > 0)) return 1
  const left = shown.until - presentationMs
  return Math.min(Math.max(left / fadeMs, 0), 1)
}
