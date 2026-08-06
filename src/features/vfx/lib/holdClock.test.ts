import { describe, expect, it } from 'vitest'

import {
  holdClockDelayMs,
  holdClockRemainingMs,
  retimeHoldClock,
  sampleHoldClock,
  startHoldClock,
} from './holdClock'

describe('holdClock', () => {
  it.each([
    [0.5, 6000],
    [1, 3000],
    [2, 1500],
  ])('schedules 3000 presentation ms at %s× in %s wall ms', (rate, wallMs) => {
    const clock = startHoldClock(3000, rate, 100)
    expect(holdClockDelayMs(clock)).toBe(wallMs)
    expect(sampleHoldClock(clock, 100 + wallMs).elapsedMs).toBe(3000)
  })

  it('preserves elapsed presentation time when the rate changes', () => {
    const started = startHoldClock(3000, 1, 0)
    const doubled = retimeHoldClock(started, 2, 1000)

    expect(doubled.elapsedMs).toBe(1000)
    expect(holdClockRemainingMs(doubled)).toBe(2000)
    expect(holdClockDelayMs(doubled)).toBe(1000)
    expect(sampleHoldClock(doubled, 2000).elapsedMs).toBe(3000)
  })

  it('does not move backwards and normalizes invalid rates', () => {
    const clock = startHoldClock(3000, 0, 1000)
    expect(clock.rate).toBe(1)
    expect(sampleHoldClock(clock, 500).elapsedMs).toBe(0)
  })
})
