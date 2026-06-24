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
  const headWidth = shaftWidthM * 2
  const headLen = Math.min(shaftWidthM * 1.8, len * 0.55)
  const baseX = endM[0] - ux * headLen
  const baseY = endM[1] - uy * headLen

  const offset = (px: number, py: number, perp: number): [number, number] => [
    px + nx * perp,
    py + ny * perp,
  ]

  return [
    offset(startM[0], startM[1], halfShaft), // P1 — start left
    offset(baseX, baseY, halfShaft), // P2 — shaft end left
    offset(baseX, baseY, headWidth), // P3 — head left
    [endM[0], endM[1]], // P4 — tip
    offset(baseX, baseY, -headWidth), // P5 — head right
    offset(baseX, baseY, -halfShaft), // P6 — shaft end right
    offset(startM[0], startM[1], -halfShaft), // P7 — start right
  ]
}
