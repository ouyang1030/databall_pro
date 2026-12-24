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
import type { FrameIndex } from '@/lib/bindings'
import { frameOfTime, snapMsToFramePts } from './frameNav'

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
 * Valid holds sorted by `sourceMs` ascending — the single "effective hold"
 * filter shared by the duration and mapping functions so they can never
 * disagree about which holds count. Drops non-finite/negative times and
 * non-positive durations; `maxSourceMs` additionally drops holds whose frozen
 * frame is past the clip end (a stale row must not stretch export *or* shift
 * the mapping). Callers persist/store holds in this order.
 */
export function normalizeHolds(
  holds: readonly HoldSegment[],
  maxSourceMs = Number.POSITIVE_INFINITY
): HoldSegment[] {
  return holds
    .filter(
      h =>
        Number.isFinite(h.sourceMs) &&
        h.sourceMs >= 0 &&
        h.sourceMs <= maxSourceMs &&
        Number.isFinite(h.holdDurationMs) &&
        h.holdDurationMs > 0
    )
    .slice()
    .sort((a, b) => a.sourceMs - b.sourceMs)
}

/** Total presentation duration: source duration plus every in-clip hold.
 *  Uses the same `normalizeHolds(_, sourceDurationMs)` set as the mapping
 *  functions, so the overlay sequence length and `presToSource` agree. */
export function presentationDurationMs(
  sourceDurationMs: number,
  holds: readonly HoldSegment[]
): number {
  return normalizeHolds(holds, sourceDurationMs).reduce(
    (total, h) => total + h.holdDurationMs,
    sourceDurationMs
  )
}

/**
 * Map a presentation timestamp to its source frame + hold context.
 * Inside a hold the source clock freezes at the hold's `sourceMs` while
 * `holdOffsetMs` advances; between holds source time resumes 1:1.
 */
export function presToSource(
  presMs: number,
  holds: readonly HoldSegment[],
  maxSourceMs = Number.POSITIVE_INFINITY
): PresentationPoint {
  const t = Math.max(0, presMs)
  let inserted = 0
  for (const h of normalizeHolds(holds, maxSourceMs)) {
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
  holds: readonly HoldSegment[],
  maxSourceMs = Number.POSITIVE_INFINITY
): number {
  const t = Math.max(0, sourceMs)
  let inserted = 0
  for (const h of normalizeHolds(holds, maxSourceMs)) {
    if (h.sourceMs < t) inserted += h.holdDurationMs
    else break
  }
  return t + inserted
}

/**
 * Bounds on a freeze hold's duration.
 *
 * Nothing bounded it: any positive number reached the store and the saved
 * blob. A tiny one is a flicker, not a freeze; a huge one overflowed the
 * preview's resume timer (browsers fire a `setTimeout` beyond 2^31 − 1 ms at
 * once, ending the hold instantly) and was refused by the burn-in export.
 * The minimum matches the duration field's step; ten minutes is far past any
 * explanation a freeze is for, and far inside both limits.
 */
export const MIN_HOLD_DURATION_MS = 500
export const MAX_HOLD_DURATION_MS = 10 * 60 * 1000

/** A positive `ms` brought inside the hold-duration bounds; null for zero,
 *  negatives and non-numbers, which are refused rather than rounded up. */
export function clampHoldDurationMs(ms: number): number | null {
  if (!Number.isFinite(ms) || ms <= 0) return null
  return Math.min(MAX_HOLD_DURATION_MS, Math.max(MIN_HOLD_DURATION_MS, ms))
}

/** Tolerance for matching a paused `video.currentTime` to a hold's frame
 *  before the exact PTS index has loaded — the only case that still compares
 *  milliseconds (`holdAtDisplayedFrame`). About half a 24 fps frame. It is
 *  more than a whole frame at 50/60 fps, so nothing that decides which hold a
 *  new drawing joins may use it: the store matches exactly
 *  (`vfxStore.holdForFrame`). */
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
 * The hold authored on the frame currently displayed by the video.
 *
 * A raw HTMLVideoElement time can sit anywhere inside a frame while persisted
 * holds use that frame's exact PTS. Comparing milliseconds therefore fails
 * near the end of a 24/25 fps frame and when the asynchronous PTS index arrives
 * after an early drawing. With an index, compare frame identity on both sides;
 * before it lands, retain the tolerant timestamp fallback.
 */
export function holdAtDisplayedFrame(
  holds: readonly HoldSegment[],
  index: FrameIndex | null,
  sourceMs: number
): HoldSegment | null {
  if (!index || index.ptsMs.length === 0) {
    return holdAtSourceMs(holds, sourceMs)
  }
  const displayedFrame = frameOfTime(index, sourceMs / 1000)
  for (const hold of holds) {
    if (frameOfTime(index, hold.sourceMs / 1000) === displayedFrame) {
      return hold
    }
  }
  return null
}

/**
 * Presentation time of a frame while the video plays on. A hold on that very
 * frame is over by then, or playback would be standing there; `sourceToPres`
 * goes back to where the hold began.
 */
export function playbackToPres(
  sourceMs: number,
  holds: readonly HoldSegment[],
  index: FrameIndex | null
): number {
  const passed = holdAtDisplayedFrame(holds, index, sourceMs)
  return passed
    ? sourceToPres(passed.sourceMs, holds) + passed.holdDurationMs
    : sourceToPres(sourceMs, holds)
}

/** Canonical commit timestamp that reuses any hold on the displayed frame. */
export function holdSourceMsForDisplayedFrame(
  holds: readonly HoldSegment[],
  index: FrameIndex | null,
  sourceMs: number
): number {
  return (
    holdAtDisplayedFrame(holds, index, sourceMs)?.sourceMs ??
    snapMsToFramePts(index, sourceMs)
  )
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

/**
 * Whether a drawing belongs on a frame. The time on the clock can be a little
 * after the time of the frame on screen, and drawings start and end at either:
 * one that ends at the frame still belongs to it.
 */
export function isEffectOnFrame(
  effect: VfxEffect,
  frameMs: number,
  clockMs: number,
  activeHoldId: string | null
): boolean {
  return (
    isEffectVisibleInPresentation(effect, frameMs, activeHoldId) ||
    isEffectVisibleInPresentation(effect, clockMs, activeHoldId)
  )
}
