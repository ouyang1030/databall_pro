import { describe, it, expect } from 'vitest'

import {
  solveHomographyN,
  invert3x3,
  applyHomography,
  type Mat3,
  type Vec2,
} from './homography'

// FIFA corners (TL, TR, BR, BL).
const FIELD: Vec2[] = [
  [0, 0],
  [105, 0],
  [105, 68],
  [0, 68],
]
// A plausible broadcast-camera quad in pixels.
const PIXEL: Vec2[] = [
  [120, 80],
  [1800, 95],
  [1900, 1000],
  [60, 980],
]

describe('solveHomographyN', () => {
  it('maps each pixel correspondence back to its field point', () => {
    const pairs = PIXEL.map((pixel, i) => ({ pixel, field: FIELD[i]! }))
    const h = solveHomographyN(pairs)
    expect(h).not.toBeNull()
    for (let i = 0; i < PIXEL.length; i++) {
      const mapped = applyHomography(h as Mat3, PIXEL[i]!)
      expect(mapped[0]).toBeCloseTo(FIELD[i]![0], 4)
      expect(mapped[1]).toBeCloseTo(FIELD[i]![1], 4)
    }
  })

  it('stays consistent when an over-determined (5th) point is added', () => {
    // Derive the 4-corner homography, then synthesize a 5th correspondence
    // (center spot) that lies exactly on it. A consistent over-determined
    // system should still reproduce the corner round-trip.
    const h0 = solveHomographyN(
      PIXEL.map((pixel, i) => ({ pixel, field: FIELD[i]! }))
    ) as Mat3
    const inv0 = invert3x3(h0) as Mat3
    const center: Vec2 = [52.5, 34]
    const centerPx = applyHomography(inv0, center)

    const h = solveHomographyN([
      ...PIXEL.map((pixel, i) => ({ pixel, field: FIELD[i]! })),
      { pixel: centerPx, field: center },
    ])
    expect(h).not.toBeNull()
    const inv = invert3x3(h as Mat3) as Mat3
    for (let i = 0; i < FIELD.length; i++) {
      const px = applyHomography(inv, FIELD[i]!)
      expect(px[0]).toBeCloseTo(PIXEL[i]![0], 1)
      expect(px[1]).toBeCloseTo(PIXEL[i]![1], 1)
    }
  })

  it('is stable to a small drag when correspondences include off-screen points', () => {
    // Reproduces the "drag one point and the overlay flies everywhere" bug:
    // a panned camera leaves several reference points far off-screen. With
    // Hartley normalization the solve must stay well-conditioned, so nudging
    // one on-screen point by 1px moves its mapped field point by a small,
    // bounded amount — not an explosion.
    const offscreen: { pixel: Vec2; field: Vec2 }[] = [
      { pixel: [-4200, 540], field: [0, 0] },
      { pixel: [-3800, 1500], field: [0, 68] },
      { pixel: [520, 300], field: [52.5, 0] },
      { pixel: [560, 760], field: [52.5, 34] },
      { pixel: [600, 1180], field: [52.5, 68] },
      { pixel: [1400, 320], field: [105, 0] },
    ]
    const h0 = solveHomographyN(offscreen)
    expect(h0).not.toBeNull()
    const probe: Vec2 = [560, 760]
    const before = applyHomography(h0 as Mat3, probe)

    // Drag the 4th point 1px.
    const dragged = offscreen.map((p, i) =>
      i === 3 ? { ...p, pixel: [p.pixel[0] + 1, p.pixel[1]] as Vec2 } : p
    )
    const h1 = solveHomographyN(dragged)
    expect(h1).not.toBeNull()
    const after = applyHomography(h1 as Mat3, probe)
    // A 1px input nudge must not move the mapped field point more than a few
    // metres (pre-fix this could swing by hundreds).
    expect(Math.hypot(after[0] - before[0], after[1] - before[1])).toBeLessThan(
      2
    )
  })

  it('returns null for fewer than 4 correspondences', () => {
    expect(
      solveHomographyN([
        { pixel: [0, 0], field: [0, 0] },
        { pixel: [1, 0], field: [1, 0] },
        { pixel: [1, 1], field: [1, 1] },
      ])
    ).toBeNull()
  })
})

describe('invert3x3', () => {
  it('round-trips a point through H then H⁻¹', () => {
    const pairs = PIXEL.map((pixel, i) => ({ pixel, field: FIELD[i]! }))
    const h = solveHomographyN(pairs) as Mat3
    const inv = invert3x3(h) as Mat3
    const probe: Vec2 = [640, 360]
    const field = applyHomography(h, probe)
    const back = applyHomography(inv, field)
    expect(back[0]).toBeCloseTo(probe[0], 3)
    expect(back[1]).toBeCloseTo(probe[1], 3)
  })

  it('returns null for a singular matrix', () => {
    expect(invert3x3([1, 2, 3, 2, 4, 6, 1, 1, 1])).toBeNull()
  })
})
