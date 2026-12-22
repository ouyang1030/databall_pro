import type { HoldSegment, VfxEffect } from '../types'
import { isEffectVisibleInPresentation } from './presentationTime'

/** How long drawings take to leave when their freeze ends. */
export const HOLD_EXIT_FADE_MS = 250

/**
 * Opacity of an effect `holdElapsedMs` into the freeze that shows it.
 *
 * Drawings that exist only during a freeze disappeared on the very frame the
 * video moved again. They now fade over the freeze's last moments; one that
 * stays on screen afterwards keeps its opacity. On a short freeze the fade
 * takes at most a quarter of it.
 */
export function holdExitAlpha(
  effect: VfxEffect,
  hold: HoldSegment,
  holdElapsedMs: number
): number {
  if (isEffectVisibleInPresentation(effect, hold.sourceMs, null)) return 1
  const fadeMs = Math.min(HOLD_EXIT_FADE_MS, hold.holdDurationMs / 4)
  if (!(fadeMs > 0)) return 1
  const left = hold.holdDurationMs - holdElapsedMs
  return Math.min(Math.max(left / fadeMs, 0), 1)
}
