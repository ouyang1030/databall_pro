import { describe, expect, it } from 'vitest'

import {
  applyHomography,
  buildCarpetArrowVerticesM,
  buildFieldRectCornersM,
  fieldMToCanvas,
  groundCircleExtent,
  localGroundScale,
  normToFieldM,
  type Homography,
} from './projection'

const IDENTITY: Homography = [1, 0, 0, 0, 1, 0, 0, 0, 1]

/** Build a 3×3 affine homography from a 2×2 linear part + translation. */
function affine(
  a: number,
  b: number,
  c: number,
  d: number,
  tx: number,
  ty: number
): Homography {
  return [a, b, tx, c, d, ty, 0, 0, 1]
}

describe('applyHomography', () => {
  it('identity leaves points unchanged', () => {
    expect(applyHomography(IDENTITY, [3, 7])).toEqual([3, 7])
    expect(applyHomography(IDENTITY, [-1.5, 0.25])).toEqual([-1.5, 0.25])
    expect(applyHomography(IDENTITY, [0, 0])).toEqual([0, 0])
  })

  it('translation shifts the point by (tx, ty)', () => {
    const h = affine(1, 0, 0, 1, 10, -5)
    expect(applyHomography(h, [0, 0])).toEqual([10, -5])
    expect(applyHomography(h, [3, 4])).toEqual([13, -1])
  })

  it('scaling stretches around the origin', () => {
    const h = affine(2, 0, 0, 3, 0, 0)
    expect(applyHomography(h, [4, 5])).toEqual([8, 15])
  })

  it('round-trips through inverse with sub-pixel tolerance', () => {
    // Mimics the shape of a real calibration: rotation + skew + offset.
    const forward = affine(
      Math.cos(0.3),
      -Math.sin(0.3),
      Math.sin(0.3),
      Math.cos(0.3),
      12.5,
      -7.25
    )
    // Hand-computed inverse for this affine.
    const c = Math.cos(0.3)
    const s = Math.sin(0.3)
    const inverse = affine(
      c,
      s,
      -s,
      c,
      -(c * 12.5 + s * -7.25),
      -(-s * 12.5 + c * -7.25)
    )
    for (const pt of [
      [0, 0],
      [100, 50],
      [-30, 200],
      [1920, 1080],
    ] as const) {
      const projected = applyHomography(forward, pt)!
      const back = applyHomography(inverse, projected)!
      expect(back[0]).toBeCloseTo(pt[0], 6)
      expect(back[1]).toBeCloseTo(pt[1], 6)
    }
  })

  it('returns null for a degenerate matrix whose denominator collapses', () => {
    // Last row [0, 0, 0] → denominator = 0 for every input.
    const degenerate: Homography = [1, 0, 0, 0, 1, 0, 0, 0, 0]
    expect(applyHomography(degenerate, [5, 5])).toBeNull()
  })

  it('matches OpenCV-style projection for a known pitch corner mapping', () => {
    // Simple perspective-free mapping: pixel (0,0) → field (0,0),
    // (1000,0) → (50,0), (0,500) → (0,30), (1000,500) → (50,30).
    // That's just a scale of 0.05× horizontally and 0.06× vertically.
    const h = affine(0.05, 0, 0, 0.06, 0, 0)
    expect(applyHomography(h, [1000, 500])).toEqual([50, 30])
    expect(applyHomography(h, [500, 250])).toEqual([25, 15])
  })
})

describe('buildCarpetArrowVerticesM', () => {
  it('returns 7 vertices for a non-degenerate segment', () => {
    const v = buildCarpetArrowVerticesM([0, 0], [10, 0], 0.6)
    expect(v).toHaveLength(7)
  })

  it('returns empty array when start≈end (no extrusion direction)', () => {
    expect(buildCarpetArrowVerticesM([3, 3], [3, 3], 0.6)).toEqual([])
    expect(buildCarpetArrowVerticesM([0, 0], [0, 1e-5], 0.6)).toEqual([])
  })

  it('places the tip exactly at end', () => {
    const v = buildCarpetArrowVerticesM([0, 0], [10, 0], 0.6)
    const tip = v[3]!
    expect(tip).toEqual([10, 0])
  })

  it('is left/right symmetric about the start→end axis', () => {
    // Axis is +X.  Perpendicular ⇒ Y.  Each (Px, Py) on the "left" side
    // (P1, P2, P3) should mirror to a (Px, -Py) on the "right" side
    // (P7, P6, P5).
    const v = buildCarpetArrowVerticesM([0, 0], [10, 0], 0.6)
    const [p1, p2, p3, , p5, p6, p7] = v
    expect(p1![1]).toBeCloseTo(-p7![1])
    expect(p2![1]).toBeCloseTo(-p6![1])
    expect(p3![1]).toBeCloseTo(-p5![1])
    // Same X column across the mirrored pairs.
    expect(p1![0]).toBeCloseTo(p7![0])
    expect(p2![0]).toBeCloseTo(p6![0])
    expect(p3![0]).toBeCloseTo(p5![0])
  })

  it('tapers the tail and uses the full half-width at the shoulder', () => {
    const v = buildCarpetArrowVerticesM([0, 0], [10, 0], 0.6)
    // For +X axis, left perpendicular is +Y. Tail (P1) tapers to 60% of the
    // half-shaft; the shoulder (P2) is the full half-shaft (0.3).
    expect(v[0]![1]).toBeCloseTo(0.18) // P1 tail = 0.3 * 0.6
    expect(v[6]![1]).toBeCloseTo(-0.18) // P7 tail
    expect(v[1]![1]).toBeCloseTo(0.3) // P2 shoulder = half-shaft
  })

  it('head is wider than shaft (P3.y > P2.y on the left side)', () => {
    const v = buildCarpetArrowVerticesM([0, 0], [10, 0], 0.6)
    expect(Math.abs(v[2]![1])).toBeGreaterThan(Math.abs(v[1]![1]))
  })

  it('clamps headLen to ≤50% of segment length so short arrows still close', () => {
    // shaftWidthM*2.4 = 2.4 m wants a 2.4m head; len = 2m → clamped to 1.0m.
    const v = buildCarpetArrowVerticesM([0, 0], [2, 0], 1)
    const baseX = v[1]![0] // P2 sits at base-of-head on the left side
    // Base X should equal end (2) minus the clamped head length (1.0).
    expect(baseX).toBeCloseTo(2 - 1.0)
  })

  it('orients perpendicular vector correctly for non-axis-aligned segments', () => {
    // Diagonal start→end direction = +X+Y unit vector (after norm).
    // Left perpendicular = (-1,1)/sqrt(2).  The tapered tail (P1) sits at +0.18
    // along that perpendicular when shaftWidth=0.6.
    const v = buildCarpetArrowVerticesM([0, 0], [10, 10], 0.6)
    const p1 = v[0]!
    const expected = 0.18 / Math.SQRT2
    expect(p1[0]).toBeCloseTo(-expected)
    expect(p1[1]).toBeCloseTo(expected)
  })
})

describe('projection helpers (norm ↔ field ↔ canvas)', () => {
  it('normToFieldM → fieldMToCanvas round-trips to source-normalized canvas', () => {
    // Identity homography: field metres == source pixels. Source 1000×800,
    // canvas 500×400 (half). A norm point maps to canvas at the same fraction.
    const src = { width: 1000, height: 800 }
    const dims = { width: 500, height: 400 }
    const m = normToFieldM([0.25, 0.5], IDENTITY, src)
    expect(m).not.toBeNull()
    const c = fieldMToCanvas(m!, IDENTITY, src, dims)
    expect(c![0]).toBeCloseTo(0.25 * 500)
    expect(c![1]).toBeCloseTo(0.5 * 400)
  })

  it('localGroundScale reflects canvas px per field metre', () => {
    // Identity H, canvas == source → 1 field metre = 1 canvas px.
    const src = { width: 1000, height: 1000 }
    const dims = { width: 1000, height: 1000 }
    expect(localGroundScale([10, 10], IDENTITY, src, dims)).toBeCloseTo(1)
    // Canvas half the source → 0.5 px per metre.
    expect(
      localGroundScale([10, 10], IDENTITY, src, { width: 500, height: 500 })
    ).toBeCloseTo(0.5)
  })

  it('groundCircleExtent is wide and flat for a low camera', () => {
    const src = { width: 1000, height: 1000 }
    // 40 px across and 10 px into the picture per metre; then turned by 90°.
    expect(
      groundCircleExtent([5, 5], 2, affine(40, 0, 0, 10, 0, 0), src, src)
    ).toEqual([80, 20])
    expect(
      groundCircleExtent([5, 5], 2, affine(0, 40, 10, 0, 0, 0), src, src)
    ).toEqual([80, 20])
    // Seen from a corner both axes contribute to the width.
    const [width] =
      groundCircleExtent([5, 5], 1, affine(3, 4, 0, 1, 0, 0), src, src) ?? []
    expect(width).toBeCloseTo(5)
  })

  it('buildFieldRectCornersM spans two opposite corners, field-axis-aligned', () => {
    expect(buildFieldRectCornersM([2, 3], [8, 9])).toEqual([
      [2, 3],
      [8, 3],
      [8, 9],
      [2, 9],
    ])
  })
})
