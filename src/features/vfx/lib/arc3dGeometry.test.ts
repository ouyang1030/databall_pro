import { describe, expect, it } from 'vitest'

import { apexYToArcHeightM, computeArc3dApex } from './arc3dGeometry'

describe('computeArc3dApex', () => {
  it('returns null without calibration or source dims', () => {
    const dims = { width: 100, height: 100 }
    expect(computeArc3dApex([0, 0], [1, 1], 5, null, dims, dims)).toBeNull()
    expect(
      computeArc3dApex(
        [0, 0],
        [1, 1],
        5,
        { homography: [], inverseHomography: [] },
        null,
        dims
      )
    ).toBeNull()
    expect(
      computeArc3dApex(
        [0, 0],
        [1, 1],
        5,
        { homography: [], inverseHomography: [] },
        { width: 0, height: 0 },
        dims
      )
    ).toBeNull()
  })
})

describe('apexYToArcHeightM', () => {
  it('converts lift pixels to metres via the local scale', () => {
    // groundMidY 200, apexY 100 → 100 px lift; scale 20 px/m → 5 m.
    expect(apexYToArcHeightM(100, 200, 20)).toBeCloseTo(5)
  })

  it('clamps to the sane [0.3, 40] band', () => {
    expect(apexYToArcHeightM(199, 200, 20)).toBe(0.3) // ~0.05 m → floor
    expect(apexYToArcHeightM(-10_000, 200, 20)).toBe(40) // huge → ceiling
  })

  it('never goes negative when the handle is dragged below the ground', () => {
    expect(apexYToArcHeightM(300, 200, 20)).toBe(0.3)
  })

  it('returns 0 for a degenerate (non-positive) scale', () => {
    expect(apexYToArcHeightM(100, 200, 0)).toBe(0)
  })
})
