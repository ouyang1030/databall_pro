/**
 * Gaussian Kernel Density Estimation (KDE) for 2D point sets.
 *
 * Computes a density grid that can be rendered as a heatmap overlay.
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

  const sigma = bandwidth
  const sigma2 = sigma * sigma
  // Pre-compute: how many grid cells correspond to 3σ (truncation radius)
  const cellW = pitchW / gridW
  const cellH = pitchH / gridH
  const radiusCols = Math.ceil((3 * sigma) / cellW)
  const radiusRows = Math.ceil((3 * sigma) / cellH)

  let max = 0

  for (const pt of points) {
    // Map point from pitch coords to grid coords
    // Pitch coords: X ∈ [-pitchW/2, pitchW/2], Y ∈ [-pitchH/2, pitchH/2]
    const gx = ((pt.x + pitchW / 2) / pitchW) * gridW
    const gy = ((-pt.y + pitchH / 2) / pitchH) * gridH // Invert Y

    const colCenter = Math.round(gx)
    const rowCenter = Math.round(gy)

    const colMin = Math.max(0, colCenter - radiusCols)
    const colMax = Math.min(gridW - 1, colCenter + radiusCols)
    const rowMin = Math.max(0, rowCenter - radiusRows)
    const rowMax = Math.min(gridH - 1, rowCenter + radiusRows)

    for (let r = rowMin; r <= rowMax; r++) {
      for (let c = colMin; c <= colMax; c++) {
        // Convert grid cell back to pitch metres for distance calc
        const dx = (c - gx) * cellW
        const dy = (r - gy) * cellH
        const dist2 = dx * dx + dy * dy
        const weight = Math.exp(-dist2 / (2 * sigma2))
        const idx = r * gridW + c
        grid[idx] = (grid[idx] ?? 0) + weight
        const val = grid[idx] ?? 0
        if (val > max) max = val
      }
    }
  }

  return { grid, max, width: gridW, height: gridH }
}
