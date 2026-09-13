import type { TrackedPlayerRingStyle } from '../types'

export const DEFAULT_TRACKED_PLAYER_RING_STYLE: TrackedPlayerRingStyle =
  'rise-shadow'

/** Source-time entrance duration for a newly-following ring. */
export const TRACKED_PLAYER_RING_ENTRANCE_MS = 900
export const RADAR_ORBIT_CORE_PERIOD_MS = 1800
export const RADAR_ORBIT_RIM_PERIOD_MS = 3600

export function isTrackedPlayerRingStyle(
  value: unknown
): value is TrackedPlayerRingStyle {
  return value === 'rise-shadow' || value === 'radar-orbit'
}

export interface TrackedPlayerRingEntranceTiming {
  currentMs: number
  startMs: number | undefined
  tracked: boolean
  /** Live editor wall-clock time since the effect became visible. */
  revealElapsedMs?: number
  /** Static paused effects need wall time because source time is frozen. */
  paused?: boolean
  /** Burn-in uses presentation time so entrances advance inside freeze holds. */
  revealElapsedFromPresentation?: boolean
}

/**
 * Shared 900 ms entrance clock. An explicit entrance schedule arrives as a
 * presentation-derived `revealElapsedMs` and takes precedence for both static
 * and tracked rings. Otherwise tracked rings use persisted source time. Static
 * rings use source time during ordinary playback and the live visibility clock
 * while paused, so a freeze-hold entrance can advance on a frozen source frame.
 */
export function trackedPlayerRingEntranceProgress({
  currentMs,
  startMs,
  tracked,
  revealElapsedMs,
  paused = false,
  revealElapsedFromPresentation = false,
}: TrackedPlayerRingEntranceTiming): number {
  if (
    revealElapsedMs !== undefined &&
    Number.isFinite(revealElapsedMs) &&
    (revealElapsedFromPresentation ||
      (!tracked && (paused || startMs === undefined)))
  ) {
    return Math.min(
      Math.max(revealElapsedMs / TRACKED_PLAYER_RING_ENTRANCE_MS, 0),
      1
    )
  }
  if (startMs === undefined) return 1
  if (!Number.isFinite(currentMs) || !Number.isFinite(startMs)) return 1
  return Math.min(
    Math.max((currentMs - startMs) / TRACKED_PLAYER_RING_ENTRANCE_MS, 0),
    1
  )
}

/** Elapsed source time used by continuously animated tracked styles. */
export function trackedPlayerRingMotionMs(
  currentMs: number,
  startMs: number | undefined,
  tracked: boolean
): number {
  if (!tracked || !Number.isFinite(currentMs)) return 0
  const origin = startMs !== undefined && Number.isFinite(startMs) ? startMs : 0
  return Math.max(0, currentMs - origin)
}

/** Canvas-positive angles rotate clockwise because its y axis points down. */
export function radarOrbitAngles(motionMs: number): {
  core: number
  rim: number
} {
  const elapsed = Number.isFinite(motionMs) ? Math.max(0, motionMs) : 0
  return {
    core: (elapsed / RADAR_ORBIT_CORE_PERIOD_MS) * Math.PI * 2,
    rim: (elapsed / RADAR_ORBIT_RIM_PERIOD_MS) * Math.PI * 2,
  }
}

export function phaseProgress(
  progress: number,
  start: number,
  end: number
): number {
  if (end <= start) return progress >= end ? 1 : 0
  return Math.min(Math.max((progress - start) / (end - start), 0), 1)
}

export function easeOutCubic(progress: number): number {
  const t = Math.min(Math.max(progress, 0), 1)
  return 1 - (1 - t) ** 3
}
