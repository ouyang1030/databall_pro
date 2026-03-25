import { describe, it, expect } from 'vitest'
import { computeKDE } from './kde'

describe('computeKDE', () => {
  const PITCH_W = 100 // simplified 100m
  const PITCH_H = 50 // simplified 50m
  const GRID_W = 100 // 1px per meter
  const GRID_H = 50 // 1px per meter
  const BANDWIDTH = 2 // 2m sigma

  it('returns empty grid for empty input', () => {
    const result = computeKDE([], PITCH_W, PITCH_H, GRID_W, GRID_H, BANDWIDTH)
    expect(result.max).toBe(0)
    expect(result.grid.length).toBe(GRID_W * GRID_H)
    expect(result.grid.every(v => v === 0)).toBe(true)
  })

  it('computes density for a single point', () => {
    // Point at center (0,0) -> mapped to grid center (50, 25)
    const points = [{ x: 0, y: 0 }]
    const result = computeKDE(
      points,
      PITCH_W,
      PITCH_H,
      GRID_W,
      GRID_H,
      BANDWIDTH
    )

    expect(result.max).toBeGreaterThan(0)

    // Check center value is the max (or close to it)
    const centerX = 50
    const centerY = 25
    const idx = centerY * GRID_W + centerX
    expect(result.grid[idx]!).toBeCloseTo(result.max, 5)

    // Check decay: point at 3 sigma away should be very small
    // 3 sigma = 6m -> 6 pixels away
    const farX = centerX + 6
    const farIdx = centerY * GRID_W + farX
    expect(result.grid[farIdx]!).toBeLessThan(result.grid[idx]!)
  })

  it('correctly maps pitch coordinates to grid', () => {
    // Top-left of pitch (-50, 25) -> Grid (0, 0)
    // Note: Y is inverted in the implementation:
    // gy = ((-pt.y + pitchH / 2) / pitchH) * gridH
    // If pt.y = 25 (top), pitchH=50 -> (-25 + 25)/50 * 50 = 0 -> Row 0 correct.

    const points = [{ x: -50, y: 25 }]
    const result = computeKDE(
      points,
      PITCH_W,
      PITCH_H,
      GRID_W,
      GRID_H,
      BANDWIDTH
    )

    // Max should be at top-left corner
    const idx = 0 // row 0, col 0
    expect(result.grid[idx]).toBeGreaterThan(0)

    // Center should be zero (far away)
    const centerIdx = 25 * GRID_W + 50
    expect(result.grid[centerIdx]).toBe(0)
  })

  it('sums overlapping densities', () => {
    const p1 = { x: 0, y: 0 }
    const result1 = computeKDE(
      [p1],
      PITCH_W,
      PITCH_H,
      GRID_W,
      GRID_H,
      BANDWIDTH
    )

    // Two points at same location -> double density
    const result2 = computeKDE(
      [p1, p1],
      PITCH_W,
      PITCH_H,
      GRID_W,
      GRID_H,
      BANDWIDTH
    )

    const centerIdx = 25 * GRID_W + 50
    expect(result2.grid[centerIdx]!).toBeCloseTo(
      result1.grid[centerIdx]! * 2,
      5
    )
  })
})
