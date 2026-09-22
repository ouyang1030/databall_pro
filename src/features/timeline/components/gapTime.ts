export function trackingGapToVideoInterval(
  start: number,
  end: number,
  syncOffset: number,
  driftRate: number,
  duration: number
): { start: number; end: number } | null {
  if (
    ![start, end, syncOffset, driftRate, duration].every(Number.isFinite) ||
    driftRate <= 0 ||
    duration <= 0
  ) {
    return null
  }
  const videoStart = Math.max(0, (start - syncOffset) / driftRate)
  const videoEnd = Math.min(duration, (end - syncOffset) / driftRate)
  return videoEnd > videoStart ? { start: videoStart, end: videoEnd } : null
}
