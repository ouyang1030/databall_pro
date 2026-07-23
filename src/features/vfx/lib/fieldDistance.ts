import {
  applyHomography,
  type Mat3,
} from '@/features/tracking-ai/utils/homography'
import type { FieldCalibration } from '@/lib/bindings'
import type { Vec2Norm } from '../types'

const oneDecimalFormatters = new Map<string, Intl.NumberFormat>()

/**
 * Euclidean distance in METRES between two normalized [0,1] overlay points.
 *
 * Both points are first scaled to source-video pixels, then projected through
 * the calibration homography (pixel → FIFA-field metres) and measured on the
 * pitch plane — so the result is a real on-field distance, independent of camera
 * perspective (a near pair and a far pair that look the same on screen no longer
 * read as equal). Returns null when there's no calibration / source size or the
 * projection is degenerate, so callers can fall back to an unlabelled line.
 */
export function fieldMeterDistance(
  a: Vec2Norm,
  b: Vec2Norm,
  calibration: FieldCalibration | null,
  source: { width: number; height: number } | null
): number | null {
  if (!calibration || !source || source.width <= 0 || source.height <= 0) {
    return null
  }
  const h = calibration.homography as Mat3
  const fa = applyHomography(h, [a[0] * source.width, a[1] * source.height])
  const fb = applyHomography(h, [b[0] * source.width, b[1] * source.height])
  if (![fa[0], fa[1], fb[0], fb[1]].every(Number.isFinite)) return null
  return Math.hypot(fa[0] - fb[0], fa[1] - fb[1])
}

/** Compact metre label, optionally using a UI locale's decimal separator. */
export function formatMeters(meters: number, locale?: string): string {
  let value: string
  if (locale) {
    let formatter = oneDecimalFormatters.get(locale)
    if (!formatter) {
      formatter = new Intl.NumberFormat(locale, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      })
      oneDecimalFormatters.set(locale, formatter)
    }
    value = formatter.format(meters)
  } else {
    value = meters.toFixed(1)
  }
  return `${value} m`
}
