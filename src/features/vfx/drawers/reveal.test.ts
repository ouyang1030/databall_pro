import { describe, expect, it } from 'vitest'

import {
  REVEAL_DURATION_MS,
  anyRevealInProgress,
  revealProgress,
} from './reveal'

describe('revealProgress', () => {
  it('starts at 0 and reaches 1 by the end of the duration', () => {
    expect(revealProgress(0)).toBe(0)
    expect(revealProgress(REVEAL_DURATION_MS)).toBe(1)
  })

  it('clamps out-of-range elapsed times', () => {
    expect(revealProgress(-100)).toBe(0)
    expect(revealProgress(REVEAL_DURATION_MS * 5)).toBe(1)
  })

  it('eases out — past halfway in length by the time midway through', () => {
    const mid = revealProgress(REVEAL_DURATION_MS / 2)
    expect(mid).toBeGreaterThan(0.5)
    expect(mid).toBeLessThan(1)
  })

  it('is monotonically increasing', () => {
    let prev = -1
    for (let e = 0; e <= REVEAL_DURATION_MS; e += 30) {
      const p = revealProgress(e)
      expect(p).toBeGreaterThanOrEqual(prev)
      prev = p
    }
  })
})

describe('anyRevealInProgress', () => {
  it('is false for an empty clock map', () => {
    expect(anyRevealInProgress(new Map(), 1000)).toBe(false)
  })

  it('is true while an effect is still within its reveal window', () => {
    const now = 10_000
    const clocks = new Map([['a', now - 100]])
    expect(anyRevealInProgress(clocks, now)).toBe(true)
  })

  it('stays true briefly past the duration so a final full-draw tick lands', () => {
    const now = 10_000
    const clocks = new Map([['a', now - REVEAL_DURATION_MS - 20]])
    expect(anyRevealInProgress(clocks, now)).toBe(true)
  })

  it('is false once every clock is well past the duration', () => {
    const now = 10_000
    const clocks = new Map([
      ['a', now - REVEAL_DURATION_MS - 500],
      ['b', now - REVEAL_DURATION_MS - 1000],
    ])
    expect(anyRevealInProgress(clocks, now)).toBe(false)
  })
})
