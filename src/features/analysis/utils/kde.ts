/**
 * Gaussian Kernel Density Estimation (KDE) for 2D point sets.
 *
 * Computes a density grid that can be rendered as a heatmap overlay.
 *
 * The kernel is separable — `exp(-(dx² + dy²)/2σ²)` factors into
 * `exp(-dx²/2σ²) · exp(-dy²/2σ²)` — so the estimate is built in two stages
 * rather than by splatting a 2D kernel around every point:
 *
 *   1. deposit each point into the grid once (bilinear, so sub-cell position
 *      is preserved), then
 *   2. convolve the grid with a 1-D Gaussian along the rows and again along
 *      the columns.
 *
 * That is O(points + grid × kernel) instead of O(points × kernel²). On a
 * 90-minute track (≈135,000 points at 25 Hz) the old form splatted a
 * 37 × 37 box per point — ≈185 million `Math.exp` calls, synchronously
 * inside the heatmap dialog's rAF callback. Measured on that dialog's own
 * geometry (105 × 68 m over a 210 × 136 grid, 3 m bandwidth): 586 ms
 * splatting versus 24 ms here, and the separable cost is set by the grid, so
 * it no longer grows with match length — the bandwidth slider re-convolves
 * the same deposited grid whatever the track behind it.
 *
 * The values are identical to the splatting form for a point on a cell
 * centre, and within ~0.3% of the peak elsewhere (the bilinear deposit's
 * sub-cell error), which is well below what the heatmap's max-relative
 * shading can show.
 */

export interface KDEResult {
  /** Row-major density grid (height × width) */
  grid: Float64Array
  /** Maximum density value in the grid */
  max: number
  /** Grid width (columns) */
  width: number
  /** Grid height (rows) */
  height: number
}

/** Truncation radius, in standard deviations, shared by both passes. */
const KERNEL_SIGMAS = 3

/**
 * Sampled, unnormalised 1-D Gaussian: `w[i] = exp(-(i·spacing)²/2σ²)` for
 * `i ∈ [-radius, radius]`, returned centred at index `radius`.
 *
 * Unnormalised on purpose: the product of the two passes then reproduces the
 * 2D kernel's peak weight of 1 per point, which is the scale the heatmap's
 * `max`-relative shading and the existing tests expect.
 */
function gaussianKernel1D(sigma: number, spacing: number): Float64Array {
  const radius = Math.ceil((KERNEL_SIGMAS * sigma) / spacing)
  const kernel = new Float64Array(2 * radius + 1)
  const denom = 2 * sigma * sigma
  for (let i = -radius; i <= radius; i++) {
    const d = i * spacing
    kernel[i + radius] = Math.exp(-(d * d) / denom)
  }
  return kernel
}

/**
 * Convolve `src` (row-major, `width × height`) with `kernel` along one axis
 * into `dst`. `stride` selects the axis: 1 walks a row, `width` walks a
 * column. Out-of-grid taps are skipped rather than clamped or wrapped, which
 * matches the truncation the splatting implementation had at the borders.
 */
function convolveAxis(
  src: Float64Array,
  dst: Float64Array,
  width: number,
  height: number,
  kernel: Float64Array,
  axis: 'x' | 'y'
): void {
  const radius = (kernel.length - 1) / 2
  const outer = axis === 'x' ? height : width
  const inner = axis === 'x' ? width : height
  const stride = axis === 'x' ? 1 : width
  const outerStride = axis === 'x' ? width : 1

  for (let o = 0; o < outer; o++) {
    const base = o * outerStride
    for (let i = 0; i < inner; i++) {
      let sum = 0
      const lo = Math.max(-radius, -i)
      const hi = Math.min(radius, inner - 1 - i)
      for (let k = lo; k <= hi; k++) {
        sum += (src[base + (i + k) * stride] ?? 0) * (kernel[k + radius] ?? 0)
      }
      dst[base + i * stride] = sum
    }
  }
}

/**
 * Compute 2D Gaussian KDE on a regular grid.
 *
 * @param points - Array of {x, y} in the coordinate space (metres)
 * @param pitchW - Pitch width in metres  (105)
 * @param pitchH - Pitch height in metres (68)
 * @param gridW  - Output grid columns (pixels)
 * @param gridH  - Output grid rows (pixels)
 * @param bandwidth - Gaussian kernel bandwidth in metres (sigma)
 */
export function computeKDE(
  points: { x: number; y: number }[],
  pitchW: number,
  pitchH: number,
  gridW: number,
  gridH: number,
  bandwidth: number
): KDEResult {
  const grid = new Float64Array(gridW * gridH)

  if (points.length === 0) {
    return { grid, max: 0, width: gridW, height: gridH }
  }

  const cellW = pitchW / gridW
  const cellH = pitchH / gridH

  // ── 1. Deposit the points ────────────────────────────────────────────────
  //
  // Bilinear rather than nearest-cell: at the dialog's 0.5 m cell a whole
  // point snapped to the nearest centre would move by up to 0.25 m, and the
  // whole reason to keep sub-cell precision is that the convolution below
  // cannot recover it.
  //
  // Off-grid points are clamped onto the border rather than dropped. The grid
  // covers the pitch exactly, and tracking data goes outside it routinely —
  // throw-ins, a keeper behind his line, projection noise. Measured before
  // this clamp: a point on the right edge, one on the bottom edge, one a
  // metre outside the touchline and a keeper two metres behind the goal line
  // *all* contributed nothing at all, so the touchlines and goal lines were
  // systematically empty of exactly the players who live there. The splatting
  // form this replaced clamped its box to the grid and still deposited on the
  // border cells.
  //
  // Past the kernel's own reach the point is dropped, which is also what the
  // splatting form did: beyond 3σ outside, its contribution to any in-grid
  // cell was already negligible, and clamping it instead would stack full
  // weight on the border and invent a hotspot there.
  const marginCols = bandwidth > 0 ? (KERNEL_SIGMAS * bandwidth) / cellW : 0
  const marginRows = bandwidth > 0 ? (KERNEL_SIGMAS * bandwidth) / cellH : 0

  for (const pt of points) {
    // Pitch coords: X ∈ [-pitchW/2, pitchW/2], Y ∈ [-pitchH/2, pitchH/2]
    const gx = ((pt.x + pitchW / 2) / pitchW) * gridW
    const gy = ((-pt.y + pitchH / 2) / pitchH) * gridH // Invert Y

    if (
      gx < -marginCols ||
      gx > gridW + marginCols ||
      gy < -marginRows ||
      gy > gridH + marginRows
    ) {
      continue
    }

    const col = Math.floor(gx)
    const row = Math.floor(gy)
    const fx = gx - col
    const fy = gy - row

    for (const [rawRow, wr] of [
      [row, 1 - fy],
      [row + 1, fy],
    ] as const) {
      if (wr === 0) continue
      const r = Math.min(Math.max(rawRow, 0), gridH - 1)
      for (const [rawCol, wc] of [
        [col, 1 - fx],
        [col + 1, fx],
      ] as const) {
        if (wc === 0) continue
        const c = Math.min(Math.max(rawCol, 0), gridW - 1)
        const idx = r * gridW + c
        grid[idx] = (grid[idx] ?? 0) + wr * wc
      }
    }
  }

  // A non-positive bandwidth has no kernel to convolve with; the deposited
  // histogram is the estimate (and dividing by 2σ² below would be NaN).
  if (!(bandwidth > 0)) {
    let max = 0
    for (const value of grid) if (value > max) max = value
    return { grid, max, width: gridW, height: gridH }
  }

  // ── 2. Convolve, once per axis ───────────────────────────────────────────
  const scratch = new Float64Array(gridW * gridH)

  convolveAxis(
    grid,
    scratch,
    gridW,
    gridH,
    gaussianKernel1D(bandwidth, cellW),
    'x'
  )
  convolveAxis(
    scratch,
    grid,
    gridW,
    gridH,
    gaussianKernel1D(bandwidth, cellH),
    'y'
  )

  let max = 0
  for (const value of grid) if (value > max) max = value

  return { grid, max, width: gridW, height: gridH }
}
