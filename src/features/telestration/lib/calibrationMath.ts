import {
  solveHomographyN,
  invert3x3,
  type Mat3,
} from '@/features/tracking-ai/utils/homography'
import {
  FIELD_LENGTH_M,
  FIELD_WIDTH_M,
} from '@/features/tracking-ai/utils/fieldReferences'
import type { FieldCalibration, CalibrationTrackSample } from '@/lib/bindings'

/** FIFA pitch corners (TL, TR, BR, BL) in meters — matches FIFA_FIELD_CORNERS
 *  on the Rust side; used to synthesize the inline editor's preview overlay. */
const FIFA_CORNERS: [
  [number, number],
  [number, number],
  [number, number],
  [number, number],
] = [
  [0, 0],
  [FIELD_LENGTH_M, 0],
  [FIELD_LENGTH_M, FIELD_WIDTH_M],
  [0, FIELD_WIDTH_M],
]

/** How much more a hand-corrected point counts than an auto-seeded one in the
 *  homography solve. High enough that a couple of manual drags clearly steer
 *  the fit, low enough that the auto points still stabilise the global pose. */
export const MANUAL_POINT_WEIGHT = 80

/**
 * Build a throwaway `FieldCalibration` from the inline editor's working points
 * so the field overlay follows the dragged handles live (no IPC per
 * pointermove). Only `fieldCorners` + `inverseHomography` are read by
 * `drawCalibrationOverlay`, so a partial object cast is enough. Returns null
 * when there are < 4 points or the solve is degenerate (caller keeps the last
 * good overlay).
 */
export function previewCalibrationFromWorkingPoints(
  points: readonly {
    pixel: [number, number]
    field: [number, number]
    manual?: boolean
  }[]
): FieldCalibration | null {
  if (points.length < 4) return null
  const weighted = points.map(p => ({
    pixel: p.pixel,
    field: p.field,
    weight: p.manual ? MANUAL_POINT_WEIGHT : 1,
  }))
  const h: Mat3 | null = solveHomographyN(weighted)
  if (!h) return null
  const inv = invert3x3(h)
  if (!inv) return null
  return {
    fieldCorners: FIFA_CORNERS,
    inverseHomography: inv,
  } as unknown as FieldCalibration
}

/**
 * Build the overlay's `FieldCalibration` for `timeMs` from the pre-fetched dense
 * corner track (`calibrationTrackSeries`). Binary-searches the bracketing
 * samples, linearly interpolates the four corner pixels, and solves the
 * homography locally — so during playback the pitch overlay updates every
 * displayed frame with zero IPC and zero throttle (the two things that made it
 * lag-then-snap). The track corners are already SavGol-smoothed server-side, so
 * there's nothing left to shake. Returns null on an empty series or a degenerate
 * solve (caller falls back to the throttled `calibrationAtTime` path).
 */
export function calibrationFromCornerSeries(
  series: readonly CalibrationTrackSample[],
  timeMs: number
): FieldCalibration | null {
  const n = series.length
  const first = series[0]
  const last = series[n - 1]
  if (!first || !last) return null
  let corners: CalibrationTrackSample['pointsPixel']
  if (timeMs <= first.timeMs) {
    corners = first.pointsPixel
  } else if (timeMs >= last.timeMs) {
    corners = last.pointsPixel
  } else {
    // Largest index whose time is ≤ timeMs (the left bracket).
    let lo = 0
    let hi = n - 1
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1
      const m = series[mid]
      if (m && m.timeMs <= timeMs) lo = mid
      else hi = mid
    }
    const a = series[lo]
    const b = series[hi]
    if (!a || !b) return null
    const span = b.timeMs - a.timeMs
    const f = span > 0 ? (timeMs - a.timeMs) / span : 0
    corners = a.pointsPixel.map((p, i) => {
      const q = b.pointsPixel[i] ?? p
      return [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]
    }) as CalibrationTrackSample['pointsPixel']
  }
  const pairs = corners.map((px, i) => ({
    pixel: px as [number, number],
    field: (FIFA_CORNERS[i] ?? [0, 0]) as [number, number],
  }))
  const h = solveHomographyN(pairs)
  if (!h) return null
  const inv = invert3x3(h)
  if (!inv) return null
  return {
    fieldCorners: FIFA_CORNERS,
    // Forward (pixel→field) homography — needed by any pixel→metre projection
    // (player field positions, auto-distance). The overlay only reads the
    // inverse, so this used to be dropped; leaving it off makes
    // `projectPlayersToField` / `fieldMeterDistance` read `undefined`.
    homography: h,
    inverseHomography: inv,
  } as unknown as FieldCalibration
}
