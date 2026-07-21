import type { TimerEffect, TimerSegment } from '../types'

/** Whether the final timer interval is currently open and accumulating. */
export function isTimerRunning(timer: Pick<TimerEffect, 'segments'>): boolean {
  return timer.segments.at(-1)?.endMs === undefined && timer.segments.length > 0
}

/**
 * Accumulated timer duration at one source-video timestamp. Closed and open
 * intervals both clamp to `sourceMs`, making the result deterministic while
 * scrubbing and during burn-in export.
 */
export function timerElapsedAt(
  timer: Pick<TimerEffect, 'segments'>,
  sourceMs: number
): number {
  if (!Number.isFinite(sourceMs)) return 0
  let elapsed = 0
  for (const segment of timer.segments) {
    if (sourceMs <= segment.startMs) continue
    const upper = Math.min(sourceMs, segment.endMs ?? sourceMs)
    elapsed += Math.max(0, upper - segment.startMs)
  }
  return elapsed
}

/** Start or pause counting at `sourceMs`, preserving prior elapsed intervals. */
export function toggleTimerAt(
  timer: Pick<TimerEffect, 'segments'>,
  sourceMs: number
): TimerSegment[] {
  if (!Number.isFinite(sourceMs) || sourceMs < 0) return [...timer.segments]
  const segments = timer.segments.map(segment => ({ ...segment }))
  const last = segments.at(-1)
  if (last && last.endMs === undefined) {
    last.endMs = Math.max(last.startMs, sourceMs)
    return segments
  }

  // Keep intervals ordered and non-overlapping even if the analyst seeks
  // backwards before resuming an already-recorded timer.
  const startMs = Math.max(sourceMs, last?.endMs ?? sourceMs)
  segments.push({ startMs })
  return segments
}

/** Compact stopwatch label as elapsed seconds plus hundredths (`SS:CC`). */
export function formatTimerMs(elapsedMs: number): string {
  const safeMs = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0)
  const totalHundredths = Math.floor(safeMs / 10)
  const hundredths = totalHundredths % 100
  const seconds = Math.floor(totalHundredths / 100)
  return `${String(seconds).padStart(2, '0')}:${String(hundredths).padStart(2, '0')}`
}
