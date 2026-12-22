export type TimeRange = [number, number]

/** FIFA clips overlap, including counter-press and defensive transition. */
export function mergedRanges(ranges: TimeRange[]): TimeRange[] {
  const merged: TimeRange[] = []
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end)
      continue
    const last = merged.at(-1)
    if (last && last[1] >= start) last[1] = Math.max(last[1], end)
    else merged.push([start, end])
  }
  return merged
}

/** Search the disjoint intervals once per event or tracking sample. */
export function inTimeRanges(
  ranges: TimeRange[] | null,
  time: number
): boolean {
  if (!ranges) return true
  let low = 0
  let high = ranges.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    const [start, end] = ranges[mid] as TimeRange
    if (time < start) high = mid - 1
    else if (time >= end) low = mid + 1
    else return true
  }
  return false
}
