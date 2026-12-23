/**
 * Pitch-plane projection helpers.
 *
 * Lives in `lib/` (not `drawers/`) because the math is pure: no canvas,
 * no DOM, no rendering concerns.  Both the carpet-arrow drawer and the
 * (future) carpet-zone / offside-line drawers will share this code, and
 * keeping it standalone is what makes it testable without a JSDOM canvas.
 */

/** Row-major 3×3 stored as a length-9 tuple — matches
 *  `FieldCalibration.homography` / `inverseHomography` from the bindings. */
export type Homography = readonly [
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

/**
 * Apply a 3×3 homography to a 2D point.  Returns `null` when the
 * denominator collapses to zero (point projects to infinity — only
 * happens for genuinely degenerate matrices, which we'd rather surface
 * to the caller than mask with a silent default).
 */
export function applyHomography(
  h: Homography,
  pt: readonly [number, number]
): [number, number] | null {
  const x = pt[0]
  const y = pt[1]
  const w = h[6] * x + h[7] * y + h[8]
  if (Math.abs(w) < 1e-9) return null
  return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w]
}

/** Clip source resolution — the pixel space the homography is valid in. */
export interface ProjSource {
  width: number
  height: number
}

/** Canvas backing-store size an effect strokes into. */
export interface ProjDims {
  width: number
  height: number
}

/** Normalized [0,1] overlay point → pitch metres (via source pixels). Null when
 *  the source size is unknown or the projection is degenerate. */
export function normToFieldM(
  ptNorm: readonly [number, number],
  homography: Homography,
  src: ProjSource
): [number, number] | null {
  if (src.width <= 0 || src.height <= 0) return null
  return applyHomography(homography, [
    ptNorm[0] * src.width,
    ptNorm[1] * src.height,
  ])
}

/** Pitch metres → canvas pixels (via source pixels). Null when the source size
 *  is unknown or the projection is degenerate. */
export function fieldMToCanvas(
  m: readonly [number, number],
  inverseHomography: Homography,
  src: ProjSource,
  dims: ProjDims
): [number, number] | null {
  if (src.width <= 0 || src.height <= 0) return null
  const px = applyHomography(inverseHomography, m)
  if (!px) return null
  return [(px[0] / src.width) * dims.width, (px[1] / src.height) * dims.height]
}

/**
 * Approximate canvas pixels per pitch-metre at ground point `m` — the geometric
 * mean of the on-screen length of a 1 m step in field-x and field-y. Used to
 * turn a 3D height (metres) into a screen lift that naturally shrinks with
 * distance (near the camera 1 m is many px, far away few), so a lobbed arc reads
 * as "near-big, far-small". Returns 0 when the point can't be projected.
 */
export function localGroundScale(
  m: readonly [number, number],
  inverseHomography: Homography,
  src: ProjSource,
  dims: ProjDims
): number {
  const base = fieldMToCanvas(m, inverseHomography, src, dims)
  const stepX = fieldMToCanvas([m[0] + 1, m[1]], inverseHomography, src, dims)
  const stepY = fieldMToCanvas([m[0], m[1] + 1], inverseHomography, src, dims)
  if (!base || !stepX || !stepY) return 0
  const lx = Math.hypot(stepX[0] - base[0], stepX[1] - base[1])
  const ly = Math.hypot(stepY[0] - base[0], stepY[1] - base[1])
  return Math.sqrt(Math.max(lx, 1e-6) * Math.max(ly, 1e-6))
}

/**
 * Half-width and half-height on the canvas of a circle of `radiusM` lying on
 * the pitch around `m`. Null when it cannot be projected.
 */
export function groundCircleExtent(
  m: readonly [number, number],
  radiusM: number,
  inverseHomography: Homography,
  src: ProjSource,
  dims: ProjDims
): [halfWidth: number, halfHeight: number] | null {
  const at = (dx: number, dy: number) =>
    fieldMToCanvas([m[0] + dx, m[1] + dy], inverseHomography, src, dims)
  const [a, b] = [at(radiusM, 0), at(-radiusM, 0)]
  const [c, d] = [at(0, radiusM), at(0, -radiusM)]
  if (!a || !b || !c || !d) return null
  // This close the projection is all but linear: the circle becomes the ellipse
  // p·cos t + q·sin t, which reaches √(p² + q²) along either screen axis.
  return [
    Math.hypot(a[0] - b[0], c[0] - d[0]) / 2,
    Math.hypot(a[1] - b[1], c[1] - d[1]) / 2,
  ]
}

/** Four corners (pitch metres, draw order) of the field-axis-aligned rectangle
 *  spanned by two opposite corners — projects to a grass-hugging trapezoid. */
export function buildFieldRectCornersM(
  aM: readonly [number, number],
  bM: readonly [number, number]
): [number, number][] {
  return [
    [aM[0], aM[1]],
    [bM[0], aM[1]],
    [bM[0], bM[1]],
    [aM[0], bM[1]],
  ]
}

/**
 * Build a 7-vertex carpet-arrow polygon in pitch metres.
 *
 *           P4 (tip)
 *          /  \
 *         /    \
 *      P3+      +P5
 *        |      |
 *      P2|      |P6
 *        |      |
 *      P1+______+P7
 *
 * Returns an empty array when `start ≈ end` (no direction to extrude
 * the polygon along — caller decides whether to skip rendering or
 * fall back to a different shape).
 */
export function buildCarpetArrowVerticesM(
  startM: readonly [number, number],
  endM: readonly [number, number],
  shaftWidthM: number
): [number, number][] {
  const dx = endM[0] - startM[0]
  const dy = endM[1] - startM[1]
  const len = Math.hypot(dx, dy)
  if (len < 1e-4) return []

  const ux = dx / len
  const uy = dy / len
  // Left-perpendicular unit vector.
  const nx = -uy
  const ny = ux

  const halfShaft = shaftWidthM / 2
  // A gentle wedge — the tail is narrower than the shoulder — reads as a
  // purposeful "from → to" instead of a flat bar, and the head barbs sit a touch
  // wider/shorter than before so the tip stays crisp at broadcast scale.
  const tailHalf = halfShaft * 0.6
  const headHalf = shaftWidthM * 2.1
  const headLen = Math.min(shaftWidthM * 2.4, len * 0.5)
  const baseX = endM[0] - ux * headLen
  const baseY = endM[1] - uy * headLen

  const offset = (px: number, py: number, perp: number): [number, number] => [
    px + nx * perp,
    py + ny * perp,
  ]

  return [
    offset(startM[0], startM[1], tailHalf), // P1 — tail left (narrow)
    offset(baseX, baseY, halfShaft), // P2 — shoulder left
    offset(baseX, baseY, headHalf), // P3 — head barb left
    [endM[0], endM[1]], // P4 — tip
    offset(baseX, baseY, -headHalf), // P5 — head barb right
    offset(baseX, baseY, -halfShaft), // P6 — shoulder right
    offset(startM[0], startM[1], -tailHalf), // P7 — tail right
  ]
}
