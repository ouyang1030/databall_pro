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

// ── Separable form ─────────────────────────────────────────────────────────
//
// The estimate used to be built by splatting a 2D Gaussian around every
// point: O(points × kernel²) `Math.exp` calls on the UI thread, ≈185 million
// of them for a 90-minute track at the dialog's default bandwidth. These
// tests pin the two properties that replacement rests on — that the values
// are the same, and that the work no longer scales with the number of points.

describe('computeKDE — separable convolution', () => {
  const PITCH_W = 100
  const PITCH_H = 50
  const GRID_W = 100
  const GRID_H = 50
  const BANDWIDTH = 2

  /** The pre-existing implementation, kept here as the reference. */
  function splatKDE(
    points: { x: number; y: number }[],
    bandwidth: number
  ): Float64Array {
    const grid = new Float64Array(GRID_W * GRID_H)
    const sigma2 = bandwidth * bandwidth
    const cellW = PITCH_W / GRID_W
    const cellH = PITCH_H / GRID_H
    const radiusCols = Math.ceil((3 * bandwidth) / cellW)
    const radiusRows = Math.ceil((3 * bandwidth) / cellH)
    for (const pt of points) {
      const gx = ((pt.x + PITCH_W / 2) / PITCH_W) * GRID_W
      const gy = ((-pt.y + PITCH_H / 2) / PITCH_H) * GRID_H
      const colCenter = Math.round(gx)
      const rowCenter = Math.round(gy)
      for (
        let r = Math.max(0, rowCenter - radiusRows);
        r <= Math.min(GRID_H - 1, rowCenter + radiusRows);
        r++
      ) {
        for (
          let c = Math.max(0, colCenter - radiusCols);
          c <= Math.min(GRID_W - 1, colCenter + radiusCols);
          c++
        ) {
          const dx = (c - gx) * cellW
          const dy = (r - gy) * cellH
          grid[r * GRID_W + c]! += Math.exp(-(dx * dx + dy * dy) / (2 * sigma2))
        }
      }
    }
    return grid
  }

  it('reproduces the splatting form for points on cell centres', () => {
    // Cell centres are integer grid coordinates here, so the deposit is exact
    // and the two forms must agree to floating-point precision.
    const points = [
      { x: 0, y: 0 },
      { x: -20, y: 10 },
      { x: 30, y: -5 },
    ]
    const separable = computeKDE(
      points,
      PITCH_W,
      PITCH_H,
      GRID_W,
      GRID_H,
      BANDWIDTH
    )
    const reference = splatKDE(points, BANDWIDTH)

    for (let i = 0; i < reference.length; i++) {
      expect(separable.grid[i]!).toBeCloseTo(reference[i]!, 10)
    }
  })

  it('stays within the bilinear deposit error off-centre', () => {
    // Off a cell centre the deposit splits the point between neighbours
    // instead of re-evaluating the kernel at its exact position. Measured on
    // the dialog's own geometry (0.5 m cells, 3 m bandwidth) the worst cell
    // differs from the splatting form by ~0.3% of the peak, single point or
    // full track; this bound is that measurement with room to spare.
    const DIALOG_PITCH_W = 105
    const DIALOG_PITCH_H = 68
    const DIALOG_GRID_W = 210
    const DIALOG_GRID_H = 136
    const DIALOG_BANDWIDTH = 3

    const dialogSplat = (points: { x: number; y: number }[]) => {
      const grid = new Float64Array(DIALOG_GRID_W * DIALOG_GRID_H)
      const sigma2 = DIALOG_BANDWIDTH * DIALOG_BANDWIDTH
      const cellW = DIALOG_PITCH_W / DIALOG_GRID_W
      const cellH = DIALOG_PITCH_H / DIALOG_GRID_H
      const radiusCols = Math.ceil((3 * DIALOG_BANDWIDTH) / cellW)
      const radiusRows = Math.ceil((3 * DIALOG_BANDWIDTH) / cellH)
      for (const pt of points) {
        const gx =
          ((pt.x + DIALOG_PITCH_W / 2) / DIALOG_PITCH_W) * DIALOG_GRID_W
        const gy =
          ((-pt.y + DIALOG_PITCH_H / 2) / DIALOG_PITCH_H) * DIALOG_GRID_H
        const colCenter = Math.round(gx)
        const rowCenter = Math.round(gy)
        for (
          let r = Math.max(0, rowCenter - radiusRows);
          r <= Math.min(DIALOG_GRID_H - 1, rowCenter + radiusRows);
          r++
        ) {
          for (
            let c = Math.max(0, colCenter - radiusCols);
            c <= Math.min(DIALOG_GRID_W - 1, colCenter + radiusCols);
            c++
          ) {
            const dx = (c - gx) * cellW
            const dy = (r - gy) * cellH
            grid[r * DIALOG_GRID_W + c]! += Math.exp(
              -(dx * dx + dy * dy) / (2 * sigma2)
            )
          }
        }
      }
      return grid
    }

    // A deterministic scatter, so the bound is reproducible.
    let seed = 42
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed / 2147483648
    }
    const points = Array.from({ length: 2000 }, () => ({
      x: (random() - 0.5) * 80,
      y: (random() - 0.5) * 50,
    }))

    const separable = computeKDE(
      points,
      DIALOG_PITCH_W,
      DIALOG_PITCH_H,
      DIALOG_GRID_W,
      DIALOG_GRID_H,
      DIALOG_BANDWIDTH
    )
    const reference = dialogSplat(points)

    let peak = 0
    let worst = 0
    for (let i = 0; i < reference.length; i++) {
      peak = Math.max(peak, reference[i]!)
      worst = Math.max(worst, Math.abs(separable.grid[i]! - reference[i]!))
    }
    expect(worst / peak).toBeLessThan(0.01)
  })

  it('costs the same kernel evaluations whatever the track length', () => {
    // The regression this guards: kernel cost per point. `Math.exp` is now
    // called only while sampling the two 1-D kernels, so the count is a
    // function of bandwidth and grid, never of how long the player played.
    const exp = Math.exp
    let calls = 0
    const counted = (value: number) => {
      calls++
      return exp(value)
    }

    const measure = (n: number) => {
      const points = Array.from({ length: n }, (_, i) => ({
        x: (i % 80) - 40,
        y: (i % 40) - 20,
      }))
      calls = 0
      Math.exp = counted
      try {
        computeKDE(points, PITCH_W, PITCH_H, GRID_W, GRID_H, BANDWIDTH)
      } finally {
        Math.exp = exp
      }
      return calls
    }

    const few = measure(10)
    const many = measure(50_000)
    expect(many).toBe(few)
    // Two 1-D kernels of radius ceil(3σ/cell) = 6 → 13 samples each.
    expect(few).toBe(26)
  })

  it('keeps the players who live on the touchline and the goal line', () => {
    // The grid covers the pitch exactly, so a player on the touchline maps to
    // `gx === GRID_W` and a keeper on his line to `gy === GRID_H` — one cell
    // past the last node the grid samples. They used to be dropped outright,
    // which emptied the lines of exactly the players who spend the match on
    // them.
    //
    // Not at *full* weight, and they should not be: the nearest sampled node
    // is a cell away, and the reference form puts `exp(-cell²/2σ²)` there for
    // that reason. It is 0.88 at this test's coarse 1 m cell and 0.986 on the
    // dialog's 0.5 m one.
    for (const [label, point] of [
      ['right touchline', { x: PITCH_W / 2, y: 0 }],
      ['bottom goal line', { x: 0, y: -PITCH_H / 2 }],
    ] as const) {
      const result = computeKDE(
        [point],
        PITCH_W,
        PITCH_H,
        GRID_W,
        GRID_H,
        BANDWIDTH
      )
      const reference = splatKDE([point], BANDWIDTH)

      expect(result.max, `${label} contributed nothing`).toBeGreaterThan(0)
      for (let i = 0; i < reference.length; i++) {
        expect(result.grid[i]!, label).toBeCloseTo(reference[i]!, 10)
      }
    }
  })

  it('measures an off-pitch point from where it actually is', () => {
    // Between "dropped" and "clamped onto the border" there is the answer the
    // splatting form gave: every cell of the pitch gets the point's own kernel
    // value at the real distance to it.
    //
    // Depositing on the border and scaling by `exp(-d²/2σ²)` gets the border
    // cell right and then the convolution spreads that value inward, so a
    // cell `x` metres inside receives `exp(-d²/2σ²)·exp(-x²/2σ²)` where the
    // kernel says `exp(-(d+x)²/2σ²)` — 6× too much at d = 8 m, x = 2 m,
    // σ = 3 m. Depositing into a grid padded by the truncation radius removes
    // the approximation instead of tightening it, so this compares whole
    // grids against the reference rather than one ratio.
    //
    // Off-pitch samples are routine: throw-ins, calibration drift, the
    // tracker picking up the bench.
    const DIALOG_BANDWIDTH = 3

    const peaks: number[] = []
    for (const metresOutside of [2, 4, 6]) {
      const point = { x: PITCH_W / 2 + metresOutside, y: 0 }
      const result = computeKDE(
        [point],
        PITCH_W,
        PITCH_H,
        GRID_W,
        GRID_H,
        DIALOG_BANDWIDTH
      )
      const reference = splatKDE([point], DIALOG_BANDWIDTH)

      expect(result.max, `${metresOutside} m outside`).toBeGreaterThan(0)
      for (let i = 0; i < reference.length; i++) {
        expect(result.grid[i]!, `${metresOutside} m outside`).toBeCloseTo(
          reference[i]!,
          10
        )
      }
      peaks.push(result.max)
    }

    // Falloff, not just three values that each match: a constant sequence
    // would satisfy every check above taken one at a time.
    expect(peaks[0]!).toBeGreaterThan(peaks[1]!)
    expect(peaks[1]!).toBeGreaterThan(peaks[2]!)
  })

  it('combines the two axes by euclidean distance for a corner point', () => {
    // A point outside on both axes is `sqrt(dx² + dy²)` from a cell, not the
    // larger of the two and not their sum. Only the euclidean combination
    // gives the kernel its circular shape past the corner, and the reference
    // form — which evaluates the 2D kernel per cell — is what says so.
    const DIALOG_BANDWIDTH = 3
    const corner = { x: PITCH_W / 2 + 3, y: -(PITCH_H / 2 + 4) }

    const result = computeKDE(
      [corner],
      PITCH_W,
      PITCH_H,
      GRID_W,
      GRID_H,
      DIALOG_BANDWIDTH
    )
    const reference = splatKDE([corner], DIALOG_BANDWIDTH)

    expect(result.max).toBeGreaterThan(0)
    for (let i = 0; i < reference.length; i++) {
      expect(result.grid[i]!).toBeCloseTo(reference[i]!, 10)
    }
  })

  it('drops the tap that falls past the margin instead of clamping it back', () => {
    // The last cell-wide band of the acceptance gate is the case the
    // reference-comparison tests above cannot see: they all use points on
    // cell centres, where the upper bilinear tap carries zero weight and is
    // skipped anyway.
    //
    // Here it carries 0.4 of the point and lands one cell past the margin.
    // Clamping it back onto the margin's outermost cell — which sits exactly
    // the kernel's reach from the pitch — puts the whole unit there instead
    // of 0.6, and the pitch's edge column then reads 0.0111 where it should
    // read 0.0067: a touchline hotspot invented out of a point 5.4 m off the
    // pitch, which is the error the margin exists to remove.
    const point = { x: PITCH_W / 2 + 5.4, y: 0 }
    const result = computeKDE(
      [point],
      PITCH_W,
      PITCH_H,
      GRID_W,
      GRID_H,
      BANDWIDTH
    )

    // 3σ = 6 cells at this geometry, so only the lower tap is still in reach
    // of the edge column, and it arrives at the kernel's last sampled value.
    const edge = 25 * GRID_W + (GRID_W - 1)
    expect(result.grid[edge]!).toBeCloseTo(
      0.6 * Math.exp(-36 / (2 * BANDWIDTH * BANDWIDTH)),
      10
    )

    // And the same answer the reference gives, within the bilinear deposit's
    // own error — the clamp misses that band by ~4× the tolerance.
    const reference = splatKDE([point], BANDWIDTH)
    for (let i = 0; i < reference.length; i++) {
      expect(Math.abs(result.grid[i]! - reference[i]!)).toBeLessThan(0.003)
    }
  })

  it('drops points beyond the kernel reach instead of stacking them on the border', () => {
    // Clamping without a cutoff would put a far-off point at full weight on
    // the edge cell and invent a hotspot there. The cutoff is the kernel's own
    // truncation radius (3σ = 6 m at this bandwidth), so the test brackets it
    // rather than picking a distance any implementation would drop.
    const justInside = computeKDE(
      [{ x: PITCH_W / 2 + 5.9, y: 0 }],
      PITCH_W,
      PITCH_H,
      GRID_W,
      GRID_H,
      BANDWIDTH
    )
    expect(justInside.max).toBeGreaterThan(0)

    const justOutside = computeKDE(
      [{ x: PITCH_W / 2 + 6.5, y: 0 }],
      PITCH_W,
      PITCH_H,
      GRID_W,
      GRID_H,
      BANDWIDTH
    )
    expect(justOutside.max).toBe(0)
  })

  it('returns the bare histogram for a non-positive bandwidth', () => {
    const result = computeKDE(
      [{ x: 0, y: 0 }],
      PITCH_W,
      PITCH_H,
      GRID_W,
      GRID_H,
      0
    )
    expect(result.max).toBe(1)
    expect(result.grid[25 * GRID_W + 50]).toBe(1)
  })
})
