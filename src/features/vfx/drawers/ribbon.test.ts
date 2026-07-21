import { describe, expect, it } from 'vitest'

import { sampleQuadratic } from './ribbon'

describe('sampleQuadratic', () => {
  it('returns n + 1 points including both endpoints', () => {
    const pts = sampleQuadratic(0, 0, 5, 10, 10, 0, 8)
    expect(pts).toHaveLength(9)
    expect(pts[0]).toEqual([0, 0])
    expect(pts[8]).toEqual([10, 0])
  })

  it('passes through the bézier midpoint at t = 0.5', () => {
    // Quadratic at t=0.5 = 0.25*P0 + 0.5*C + 0.25*P2.
    const pts = sampleQuadratic(0, 0, 4, 8, 8, 0, 2)
    // index 1 is t = 0.5
    expect(pts[1]?.[0]).toBeCloseTo(0.25 * 0 + 0.5 * 4 + 0.25 * 8)
    expect(pts[1]?.[1]).toBeCloseTo(0.25 * 0 + 0.5 * 8 + 0.25 * 0)
  })
})
