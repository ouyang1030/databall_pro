/**
 * Presentation-timeline math for freeze-frame holds — pure, so preview and
 * export share one mapping and it's testable without a `<video>`.
 *
 * Presentation time = source time with each hold's duration spliced in at its
 * `sourceMs`. All persisted effect data stays in SOURCE ms (aligned with
 * `DetectionFrame.tsMs` and the calibration keyframes); only the playback
 * controller and the burn-in exporter interpret presentation time.
 */

import type { HoldSegment, VfxEffect } from '../types'
import { isEffectVisibleAt } from '../types'

/** Where a presentation timestamp lands on the source timeline. */
export interface PresentationPoint {
  /** Source timestamp to display (frozen at the hold's frame during a hold). */
  sourceMs: number
  /** Elapsed ms inside the active hold, or null outside any hold. */
  holdOffsetMs: number | null
  /** The active hold's id, or null outside any hold. */
  holdId: string | null
}

/**
 * Holds sorted by `sourceMs` ascending. Callers persist/store holds in this
 * order; the mapping functions assume it (and `normalizeHolds` enforces it).
 */
export function normalizeHolds(holds: readonly HoldSegment[]): HoldSegment[] {
  return holds
    .filter(
      h =>
        Number.isFinite(h.sourceMs) &&
        h.sourceMs >= 0 &&
        Number.isFinite(h.holdDurationMs) &&
        h.holdDurationMs > 0
    )
    .slice()
    .sort((a, b) => a.sourceMs - b.sourceMs)
}

/** Total presentation duration: source duration plus every hold. */
export function presentationDurationMs(
  sourceDurationMs: number,
  holds: readonly HoldSegment[]
): number {
  let total = sourceDurationMs
  for (const h of holds) {
    // Holds beyond the clip never play; don't let a stale row stretch export.
    if (h.sourceMs <= sourceDurationMs) total += h.holdDurationMs
  }
  return total
}

/**
 * Map a presentation timestamp to its source frame + hold context.
 * Inside a hold the source clock freezes at the hold's `sourceMs` while
 * `holdOffsetMs` advances; between holds source time resumes 1:1.
 */
export function presToSource(
  presMs: number,
  holds: readonly HoldSegment[]
): PresentationPoint {
  const t = Math.max(0, presMs)
  let inserted = 0
  for (const h of normalizeHolds(holds)) {
    const holdStartPres = h.sourceMs + inserted
    if (t < holdStartPres) break
    if (t < holdStartPres + h.holdDurationMs) {
      return {
        sourceMs: h.sourceMs,
        holdOffsetMs: t - holdStartPres,
        holdId: h.id,
      }
    }
    inserted += h.holdDurationMs
  }
  return { sourceMs: t - inserted, holdOffsetMs: null, holdId: null }
}

/**
 * Map a source timestamp to presentation time. For a timestamp that has a
 * hold, this returns the presentation time at which the frame FIRST shows
 * (the hold's start) — the inverse of `presToSource` outside holds.
 */
export function sourceToPres(
  sourceMs: number,
  holds: readonly HoldSegment[]
): number {
  const t = Math.max(0, sourceMs)
  let inserted = 0
  for (const h of normalizeHolds(holds)) {
    if (h.sourceMs < t) inserted += h.holdDurationMs
    else break
  }
  return t + inserted
}

/** Tolerance for matching a paused `video.currentTime` to a hold's frame.
 *  Both sides are snapped to frame PTS, but currentTime round-trips through
 *  float seconds; half a 30 fps frame absorbs that. */
export const HOLD_FRAME_TOLERANCE_MS = 24

/** The hold whose frozen frame is at `sourceMs` (within tolerance), if any. */
export function holdAtSourceMs(
  holds: readonly HoldSegment[],
  sourceMs: number,
  toleranceMs: number = HOLD_FRAME_TOLERANCE_MS
): HoldSegment | null {
  for (const h of holds) {
    if (Math.abs(h.sourceMs - sourceMs) <= toleranceMs) return h
  }
  return null
}

/**
 * Effect visibility on the presentation timeline.
 *
 * - Hold-scoped effects (`holdId` set) show while their hold is active; with
 *   a source-time window they additionally show in that window ("hold +
 *   afterwards"). Without a window they are hidden outside their hold.
 * - Plain effects keep the existing source-time-window behaviour — including
 *   during a hold, where they show iff active at the frozen `sourceMs`.
 */
export function isEffectVisibleInPresentation(
  effect: VfxEffect,
  sourceMs: number,
  activeHoldId: string | null
): boolean {
  if (effect.holdId != null) {
    if (effect.holdId === activeHoldId) return true
    if (effect.startMs == null && effect.endMs == null) return false
  }
  return isEffectVisibleAt(effect, sourceMs)
}
