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
 * Slack, in grid cells, on the off-grid cutoff so a point landing exactly on
 * the truncation radius is not decided by floating-point representation.
 */
const MARGIN_EPSILON = 1e-9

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

  // The grid the deposit and the convolution work on is the output grid plus
  // one truncation radius of margin on every side.
  //
  // Without the margin an off-pitch point has nowhere to land. Clamping it
  // onto the border cell and scaling it by `exp(-d²/2σ²)` gets that one cell
  // right, but the convolution then spreads it *inward from the border*, so a
  // cell `x` metres inside receives `exp(-d²/2σ²)·exp(-x²/2σ²)` where the
  // kernel says `exp(-(d+x)²/2σ²)` — an overestimate of `exp(dx/σ²)`, about
  // 6× at d = 8 m, x = 2 m, σ = 3 m. That inflates near-touchline mass for
  // exactly the samples already least trustworthy (calibration drift, the
  // tracker picking up the bench), and since the shading is relative to `max`
  // it flattens the real distribution everywhere else.
  //
  // With the margin the point is deposited where it actually is and the
  // convolution measures the real distance, which is what the splatting form
  // this replaced computed per cell. Cropping the pitch back out at the end
  // drops the mass that fell outside it, as that form also did.
  //
  // It costs the margin's area, and the margin is 3σ wide, so the cost
  // follows the bandwidth slider: on the heatmap dialog's 210 × 136 grid the
  // work grid is 246 × 172 at its 3 m default (~1.5×) and 330 × 256 at the
  // slider's 10 m maximum (~3×). Still an order of magnitude under the
  // splatting form this replaced, and behind the slider's debounce.
  const padCols =
    bandwidth > 0 ? Math.ceil((KERNEL_SIGMAS * bandwidth) / cellW) : 0
  const padRows =
    bandwidth > 0 ? Math.ceil((KERNEL_SIGMAS * bandwidth) / cellH) : 0
  const workW = gridW + 2 * padCols
  const workH = gridH + 2 * padRows
  // With no kernel there is no margin, and the output grid is the work grid.
  const work =
    padCols === 0 && padRows === 0 ? grid : new Float64Array(workW * workH)

  // ── 1. Deposit the points ───────────────────────────────────
  //
  // Bilinear rather than nearest-cell: at the dialog's 0.5 m cell a whole
  // point snapped to the nearest centre would move by up to 0.25 m, and the
  // whole reason to keep sub-cell precision is that the convolution below
  // cannot recover it.
  //
  // Past the kernel's own reach the point is dropped, which is what the
  // splatting form did too: beyond 3σ outside, its contribution to any cell
  // of the pitch was already negligible.
  //
  // The comparison carries an epsilon because a point sitting exactly on the
  // truncation radius is otherwise decided by float noise, and the noise goes
  // either way with the grid geometry: at 3 m bandwidth a point exactly 9 m
  // outside maps to `gx = 109.000000000000014` against a margin of 109 on a
  // 100 m / 100-cell grid (dropped), and to `227.99999999999997` against 228
  // on the dialog's 105 m / 210-cell grid (kept). The 1-D kernel keeps its own
  // tap at ±radius, so the deposit gate keeps the point that lands there too.
  const marginCols =
    bandwidth > 0 ? (KERNEL_SIGMAS * bandwidth) / cellW + MARGIN_EPSILON : 0
  const marginRows =
    bandwidth > 0 ? (KERNEL_SIGMAS * bandwidth) / cellH + MARGIN_EPSILON : 0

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

    const px = gx + padCols
    const py = gy + padRows
    const col = Math.floor(px)
    const row = Math.floor(py)
    const fx = px - col
    const fy = py - row

    // A tap outside the work grid is dropped, never clamped back onto its
    // edge. The outermost cell of the margin is the kernel's own reach, so a
    // share pushed onto it from beyond arrives at the pitch's edge column
    // weighing `exp(-4.5)` where the kernel says zero — small, but wrong in
    // the direction that invents a touchline hotspot, which is what the
    // margin is here to stop. The upper tap of a point in the last cell-wide
    // band of the gate is exactly that case.
    for (const [rawRow, wr] of [
      [row, 1 - fy],
      [row + 1, fy],
    ] as const) {
      if (wr === 0 || rawRow < 0 || rawRow >= workH) continue
      for (const [rawCol, wc] of [
        [col, 1 - fx],
        [col + 1, fx],
      ] as const) {
        if (wc === 0 || rawCol < 0 || rawCol >= workW) continue
        const idx = rawRow * workW + rawCol
        work[idx] = (work[idx] ?? 0) + wr * wc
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

  // ── 2. Convolve, once per axis ──────────────────────────────
  const scratch = new Float64Array(workW * workH)

  convolveAxis(
    work,
    scratch,
    workW,
    workH,
    gaussianKernel1D(bandwidth, cellW),
    'x'
  )
  convolveAxis(
    scratch,
    work,
    workW,
    workH,
    gaussianKernel1D(bandwidth, cellH),
    'y'
  )

  // ── 3. Crop the pitch back out of the padded grid ─────────────────
  let max = 0
  for (let row = 0; row < gridH; row++) {
    const from = (row + padRows) * workW + padCols
    const to = row * gridW
    for (let col = 0; col < gridW; col++) {
      const value = work[from + col] ?? 0
      grid[to + col] = value
      if (value > max) max = value
    }
  }

  return { grid, max, width: gridW, height: gridH }
}

/** In-pitch probability per 0.5 m cell. Correct each source's truncated
 * kernel before convolution, so one second has equal mass on either wing. */
export function spatialDensity(seconds: number[], bandwidth: number) {
  const kernel = gaussianKernel1D(bandwidth, 0.5)
  const total = seconds.reduce((a, b) => a + b, 0)
  if (!total) return null
  const retained = (n: number) => {
    const mass = new Float64Array(n)
    convolveAxis(new Float64Array(n).fill(1), mass, n, 1, kernel, 'x')
    return mass
  }
  const x = retained(210),
    y = retained(136)
  const grid = Float64Array.from(
    seconds,
    (s, i) => s / total / (x[i % 210] ?? 1) / (y[Math.floor(i / 210)] ?? 1)
  )
  const temp = new Float64Array(grid.length)
  convolveAxis(grid, temp, 210, 136, kernel, 'x')
  convolveAxis(temp, grid, 210, 136, kernel, 'y')
  return grid
}
