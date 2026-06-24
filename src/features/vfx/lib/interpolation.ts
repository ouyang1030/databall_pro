import type { ArrowEffect, ArrowKeyframe, Vec2Norm } from '../types'

function lerp1(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function lerp2(a: Vec2Norm, b: Vec2Norm, t: number): Vec2Norm {
  return [lerp1(a[0], b[0], t), lerp1(a[1], b[1], t)]
}

/**
 * Resolve an arrow's `(start, end)` at a given video time. When the arrow
 * has keyframes, linearly interpolates between surrounding samples and
 * clamps outside the keyframe range. Falls back to the static `start`/`end`
 * when no keyframes are present.
 */
export function interpolateArrowAt(
  effect: ArrowEffect,
  currentMs: number
): { start: Vec2Norm; end: Vec2Norm } {
  const kfs = effect.keyframes
  if (!kfs || kfs.length === 0) {
    return { start: effect.start, end: effect.end }
  }
  const first = kfs[0]
  if (!first) return { start: effect.start, end: effect.end }
  if (kfs.length === 1) {
    return { start: first.start, end: first.end }
  }
  const last = kfs[kfs.length - 1]
  if (!last) return { start: first.start, end: first.end }
  if (currentMs <= first.tMs) {
    return { start: first.start, end: first.end }
  }
  if (currentMs >= last.tMs) {
    return { start: last.start, end: last.end }
  }
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i]
    const b = kfs[i + 1]
    if (!a || !b) continue
    if (currentMs >= a.tMs && currentMs <= b.tMs) {
      const t = (currentMs - a.tMs) / (b.tMs - a.tMs)
      return { start: lerp2(a.start, b.start, t), end: lerp2(a.end, b.end, t) }
    }
  }
  return { start: effect.start, end: effect.end }
}

/**
 * Snap window in milliseconds — if a new keyframe lands within this distance
 * of an existing one, treat it as an update of that keyframe rather than an
 * additional sample. Keeps the timeline clean during scrubbing edits.
 */
export const KEYFRAME_SNAP_MS = 50

/**
 * Produce a new sorted keyframe list with the sample at `tMs` either
 * inserted or, if a sample already exists within `KEYFRAME_SNAP_MS`,
 * replacing it.
 */
export function upsertArrowKeyframe(
  keyframes: readonly ArrowKeyframe[] | undefined,
  sample: ArrowKeyframe
): ArrowKeyframe[] {
  const list = keyframes ? [...keyframes] : []
  const matchIdx = list.findIndex(
    kf => Math.abs(kf.tMs - sample.tMs) < KEYFRAME_SNAP_MS
  )
  if (matchIdx >= 0) {
    list[matchIdx] = sample
    list.sort((a, b) => a.tMs - b.tMs)
    return list
  }
  list.push(sample)
  list.sort((a, b) => a.tMs - b.tMs)
  return list
}
