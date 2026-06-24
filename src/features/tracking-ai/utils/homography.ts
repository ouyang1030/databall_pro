// Pixel/field point + homography math shared by the inline calibration editor
// (live drag preview). The real `saveCalibration` round-trip stays the source
// of truth; these helpers just keep the overlay responsive without an IPC hop.

export type Vec2 = [number, number]

/** Row-major 3×3 homography, matching the Rust `[f64; 9]` layout. */
export type Mat3 = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
]

/** Row-major 3×3 matrix multiply: returns `a · b`. */
function matmul3(a: Mat3, b: Mat3): Mat3 {
  const m = new Array<number>(9).fill(0)
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let sum = 0
      for (let k = 0; k < 3; k++)
        sum += (a[r * 3 + k] ?? 0) * (b[k * 3 + c] ?? 0)
      m[r * 3 + c] = sum
    }
  }
  return m as Mat3
}

/**
 * Hartley isotropic normalization for a 2D point set: translate to the centroid
 * and scale so the mean distance to the origin is √2. Returns the similarity
 * transform `T` (raw → normalized) and the normalized points. See the Rust
 * `normalize_points` for why this is essential for a stable solve.
 */
function normalizePoints(pts: readonly Vec2[]): { t: Mat3; norm: Vec2[] } {
  const n = pts.length
  let cx = 0
  let cy = 0
  for (const [x, y] of pts) {
    cx += x
    cy += y
  }
  cx /= n
  cy /= n
  let meanD = 0
  for (const [x, y] of pts) meanD += Math.hypot(x - cx, y - cy)
  meanD /= n
  const s = meanD > 1e-12 ? Math.SQRT2 / meanD : 1
  const t: Mat3 = [s, 0, -s * cx, 0, s, -s * cy, 0, 0, 1]
  const norm = pts.map(([x, y]): Vec2 => [s * (x - cx), s * (y - cy)])
  return { t, norm }
}

/**
 * DLT least-squares homography from N ≥ 4 (pixel, field) correspondences —
 * the TS mirror of `solve_homography_n` in `models/calibration.rs`, used ONLY
 * for the inline editor's live drag preview (so the overlay follows the dragged
 * points without an IPC round-trip per pointermove). The backend save is still
 * the source of truth.
 *
 * Hartley-normalizes both point sets, solves the 8-unknown system (h22 ≡ 1) in
 * the normalized frame via the normal equations AᵀA x = Aᵀb (Gauss–Jordan with
 * partial pivoting), then denormalizes. The normalization is what keeps the
 * preview stable when reference points span large / off-screen pixel
 * coordinates during a camera pan. Returns null on a degenerate / singular
 * configuration (the caller keeps the last good preview).
 */
export function solveHomographyN(
  pairs: readonly { pixel: Vec2; field: Vec2; weight?: number }[]
): Mat3 | null {
  if (pairs.length < 4) return null
  const { t: tPix, norm: pn } = normalizePoints(pairs.map(p => p.pixel))
  const { t: sFld, norm: fn } = normalizePoints(pairs.map(p => p.field))

  // Accumulate AᵀA (8×8, row-major flat) and Aᵀb (8) directly — cheaper than
  // materializing the 2N×8 design matrix. An optional per-pair `weight` scales
  // that pair's squared residual, so manually-corrected points can outweigh the
  // many auto-seeded ones (a single hand-dragged point otherwise gets averaged
  // away).
  const ata = new Array<number>(64).fill(0)
  const atb = new Array<number>(8).fill(0)
  const addRow = (row: number[], rhs: number, w: number) => {
    for (let i = 0; i < 8; i++) {
      const ri = (row[i] ?? 0) * w
      for (let j = 0; j < 8; j++)
        ata[i * 8 + j] = (ata[i * 8 + j] ?? 0) + ri * (row[j] ?? 0)
      atb[i] = (atb[i] ?? 0) + ri * rhs
    }
  }
  for (let i = 0; i < pairs.length; i++) {
    const [x, y] = pn[i] as Vec2
    const [u, v] = fn[i] as Vec2
    const wRaw = pairs[i]?.weight
    const w = wRaw && wRaw > 0 ? wRaw : 1
    addRow([x, y, 1, 0, 0, 0, -x * u, -y * u], u, w)
    addRow([0, 0, 0, x, y, 1, -x * v, -y * v], v, w)
  }
  const sol = solveLinear(ata, atb, 8)
  if (!sol) return null
  const hNorm: Mat3 = [
    sol[0] ?? 0,
    sol[1] ?? 0,
    sol[2] ?? 0,
    sol[3] ?? 0,
    sol[4] ?? 0,
    sol[5] ?? 0,
    sol[6] ?? 0,
    sol[7] ?? 0,
    1,
  ]
  // Denormalize: H = S⁻¹ · H_norm · T (T normalizes pixels, S the field).
  const sInv = invert3x3(sFld)
  if (!sInv) return null
  const h = matmul3(sInv, matmul3(hNorm, tPix))
  const scale = h[8]
  if (Math.abs(scale) < 1e-12) return null
  return h.map(value => value / scale) as Mat3
}

/** Invert a row-major 3×3 matrix; null if singular (|det| ≈ 0). */
export function invert3x3(h: Mat3): Mat3 | null {
  const [a, b, c, d, e, f, g, hh, i] = h
  const A = e * i - f * hh
  const B = -(d * i - f * g)
  const C = d * hh - e * g
  const det = a * A + b * B + c * C
  if (Math.abs(det) < 1e-12) return null
  const invDet = 1 / det
  return [
    A * invDet,
    (c * hh - b * i) * invDet,
    (b * f - c * e) * invDet,
    B * invDet,
    (a * i - c * g) * invDet,
    (c * d - a * f) * invDet,
    C * invDet,
    (b * g - a * hh) * invDet,
    (a * e - b * d) * invDet,
  ]
}

/** Solve a square `n×n` linear system `M x = rhs` via Gauss–Jordan with partial
 *  pivoting. `m` is the row-major flat matrix (length n²). Returns null if the
 *  matrix is singular. */
function solveLinear(m: number[], rhs: number[], n: number): number[] | null {
  // Augmented row-major matrix, width (n+1): clone so callers aren't mutated.
  const w = n + 1
  const aug = new Array<number>(n * w).fill(0)
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) aug[r * w + c] = m[r * n + c] ?? 0
    aug[r * w + n] = rhs[r] ?? 0
  }
  const at = (r: number, c: number) => aug[r * w + c] ?? 0
  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(at(r, col)) > Math.abs(at(pivot, col))) pivot = r
    }
    if (Math.abs(at(pivot, col)) < 1e-12) return null
    // Swap rows `col` and `pivot`.
    for (let c = 0; c <= n; c++) {
      const tmp = at(col, c)
      aug[col * w + c] = at(pivot, c)
      aug[pivot * w + c] = tmp
    }
    const pivVal = at(col, col)
    for (let c = col; c <= n; c++) aug[col * w + c] = at(col, c) / pivVal
    for (let r = 0; r < n; r++) {
      if (r === col) continue
      const factor = at(r, col)
      if (factor === 0) continue
      for (let c = col; c <= n; c++) {
        aug[r * w + c] = at(r, c) - factor * at(col, c)
      }
    }
  }
  const out = new Array<number>(n)
  for (let r = 0; r < n; r++) out[r] = at(r, n)
  return out
}

/** Apply a row-major 3×3 homography to a 2D point. */
export function applyHomography(h: Mat3, pt: Vec2): Vec2 {
  const [x, y] = pt
  const denom = h[6] * x + h[7] * y + h[8]
  return [
    (h[0] * x + h[1] * y + h[2]) / denom,
    (h[3] * x + h[4] * y + h[5]) / denom,
  ]
}
