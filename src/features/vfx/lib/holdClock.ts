/**
 * Monotonic presentation-time clock for freeze holds.
 *
 * Video playback advances source time at `playbackRate`; a freeze hold has no
 * advancing source time, so we explicitly advance its presentation time by
 * wall-clock delta × rate. Keeping this math pure makes mid-hold rate changes
 * deterministic and keeps timeout scheduling separate from clock accounting.
 */

export interface HoldClock {
  readonly durationMs: number
  readonly elapsedMs: number
  readonly rate: number
  readonly sampledAtMs: number
}

export function normalizePlaybackRate(rate: number): number {
  return Number.isFinite(rate) && rate > 0 ? rate : 1
}

export function startHoldClock(
  durationMs: number,
  playbackRate: number,
  nowMs: number
): HoldClock {
  return {
    durationMs: Math.max(0, durationMs),
    elapsedMs: 0,
    rate: normalizePlaybackRate(playbackRate),
    sampledAtMs: nowMs,
  }
}

/** Account for wall time since the previous sample at the clock's current rate. */
export function sampleHoldClock(clock: HoldClock, nowMs: number): HoldClock {
  const wallElapsed = Math.max(0, nowMs - clock.sampledAtMs)
  return {
    ...clock,
    elapsedMs: Math.min(
      clock.durationMs,
      clock.elapsedMs + wallElapsed * clock.rate
    ),
    sampledAtMs: nowMs,
  }
}

/** Preserve elapsed presentation time and apply a new rate to future samples. */
export function retimeHoldClock(
  clock: HoldClock,
  playbackRate: number,
  nowMs: number
): HoldClock {
  return {
    ...sampleHoldClock(clock, nowMs),
    rate: normalizePlaybackRate(playbackRate),
  }
}

export function holdClockRemainingMs(clock: HoldClock): number {
  return Math.max(0, clock.durationMs - clock.elapsedMs)
}

/** Wall-clock delay until completion at the current playback rate. */
export function holdClockDelayMs(clock: HoldClock): number {
  return holdClockRemainingMs(clock) / clock.rate
}
