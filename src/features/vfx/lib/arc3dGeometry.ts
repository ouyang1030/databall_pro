import {
  fieldMToCanvas,
  localGroundScale,
  normToFieldM,
  type Homography,
} from './projection'

/** The lob arc's peak in screen space, plus the ground point below it and the
 *  local pixels-per-metre there — enough to draw the height handle and to turn
 *  a vertical drag back into an `arcHeightM`. */
export interface Arc3dApex {
  /** Screen px of the arc peak (t = 0.5, lifted by arcHeightM). */
  apex: [number, number]
  /** Screen px of the mid ground point directly beneath the peak. */
  groundMid: [number, number]
  /** Local pixels per metre at the mid ground point (lift = m × this). */
  scaleMid: number
}

interface CalibrationLike {
  homography: unknown
  inverseHomography: unknown
}

/**
 * Compute the lob apex geometry for the height handle. Mirrors the parabola
 * `drawArc3d` renders (peak lift = arcHeightM × local scale at t = 0.5).
 * Returns null when the clip isn't calibrated (the handle is calibrated-only,
 * matching the lob's own pitch-projected rendering).
 */
export function computeArc3dApex(
  start: readonly [number, number],
  end: readonly [number, number],
  arcHeightM: number,
  calibration: CalibrationLike | null,
  src: { width: number; height: number } | null,
  dims: { width: number; height: number }
): Arc3dApex | null {
  if (!calibration || !src || src.width <= 0 || src.height <= 0) return null
  const homography = calibration.homography as Homography
  const inverse = calibration.inverseHomography as Homography
  const startM = normToFieldM(start, homography, src)
  const endM = normToFieldM(end, homography, src)
  if (!startM || !endM) return null
  const midM: [number, number] = [
    (startM[0] + endM[0]) / 2,
    (startM[1] + endM[1]) / 2,
  ]
  const groundMid = fieldMToCanvas(midM, inverse, src, dims)
  if (!groundMid) return null
  const scaleMid = localGroundScale(midM, inverse, src, dims)
  return {
    apex: [groundMid[0], groundMid[1] - arcHeightM * scaleMid],
    groundMid,
    scaleMid,
  }
}

/** Turn a dragged apex Y (screen px) back into an `arcHeightM`, clamped to a
 *  sane range. Height grows as the handle moves up from the ground point. */
export function apexYToArcHeightM(
  apexY: number,
  groundMidY: number,
  scaleMid: number
): number {
  if (scaleMid <= 0) return 0
  const liftPx = Math.max(0, groundMidY - apexY)
  return Math.min(Math.max(liftPx / scaleMid, 0.3), 40)
}
