import type { HoldSegment } from '../types'

const MAX_CONTIGUOUS_GAP_MS = 1000

/**
 * Find the first hold crossed by contiguous forward playback. `includeStart`
 * is used exactly once when playback starts at the beginning of the clip so a
 * hold at source time zero is not lost behind the normal strict lower bound.
 */
export function findCrossedHold(
  holds: readonly HoldSegment[],
  lastMs: number,
  currentMs: number,
  includeStart = false
): HoldSegment | null {
  if (currentMs < 0 || currentMs <= lastMs) return null
  if (!includeStart) {
    if (lastMs < 0 || currentMs - lastMs > MAX_CONTIGUOUS_GAP_MS) return null
  }

  for (const hold of holds) {
    const crossedLowerBound = includeStart
      ? hold.sourceMs >= 0
      : hold.sourceMs > lastMs
    if (crossedLowerBound && hold.sourceMs <= currentMs) return hold
  }
  return null
}
