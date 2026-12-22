import { describe, expect, it } from 'vitest'

import { pointInPolygon } from '../lib/zoneArea'
import {
  MAX_REVEAL_DURATION_MS,
  REVEAL_DURATION_MS,
  anyRevealInProgress,
  revealPolygonFromCenter,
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

  it('supports the longer player-ring duration', () => {
    expect(revealProgress(450, MAX_REVEAL_DURATION_MS)).toBeCloseTo(0.875)
    expect(revealProgress(MAX_REVEAL_DURATION_MS, MAX_REVEAL_DURATION_MS)).toBe(
      1
    )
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

  it('can keep the paused redraw alive for a 900 ms ring entrance', () => {
    const now = 10_000
    const clocks = new Map([['ring', now - 700]])
    expect(anyRevealInProgress(clocks, now, MAX_REVEAL_DURATION_MS)).toBe(true)
  })
})

describe('revealPolygonFromCenter', () => {
  const triangle = [
    [0, 0],
    [1, 0],
    [0.5, 0.9],
  ] as const

  it('collapses every vertex to the arithmetic centre at zero', () => {
    expect(revealPolygonFromCenter(triangle, 0)).toEqual([
      [0.5, 0.3],
      [0.5, 0.3],
      [0.5, 0.3],
    ])
  })

  it('expands halfway and returns final geometry unchanged at one', () => {
    const halfway = revealPolygonFromCenter(triangle, 0.5)
    expect(halfway[0]).toEqual([0.25, 0.15])
    expect(halfway[1]).toEqual([0.75, 0.15])
    expect(halfway[2]?.[0]).toBeCloseTo(0.5)
    expect(halfway[2]?.[1]).toBeCloseTo(0.6)
    expect(revealPolygonFromCenter(triangle, 1)).toBe(triangle)
  })

  it('grows a concave shape from a point inside it', () => {
    const corner = [
      [0.2, 0.2],
      [0.8, 0.2],
      [0.8, 0.3],
      [0.3, 0.3],
      [0.3, 0.8],
      [0.2, 0.8],
    ] as const
    const start = revealPolygonFromCenter(corner, 0)[0]
    expect(start && pointInPolygon(start, corner)).toBe(true)
  })
})
