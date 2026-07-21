import {
  applyHomography,
  type Mat3,
} from '@/features/tracking-ai/utils/homography'
import type { FieldCalibration } from '@/lib/bindings'
import type { Detection, Vec2Norm } from '../types'

/** A player's ground-contact point projected to FIFA-field metres. */
export type FieldPosition = readonly [x: number, y: number]

/**
 * A detection's ground-contact point (feet) as a normalized [0,1] overlay point:
 * the bbox **bottom-centre**. This is the only point of a standing player that
 * lies on the pitch plane, so it's what every field-space projection must use —
 * the bbox centre floats above the plane and mis-measures.
 */
export function detectionFeet(det: Detection): Vec2Norm {
  return [det.bbox[0] + det.bbox[2] / 2, det.bbox[1] + det.bbox[3]]
}

/**
 * Project every tracked player's feet to FIFA-field metres, keyed by `trackId`.
 * The shared basis for on-field distance (and later speed / heatmaps): compute
 * once per frame from the tracking frame + the per-frame calibration.
 *
 * Skips detections without a `trackId` (ball, low-confidence flickers) and
 * non-player classes (referee, ball). Returns an empty map when there's no
 * calibration / source size; a player whose projection is degenerate
 * (non-finite) is omitted rather than emitted as a wrong position.
 */
export function projectPlayersToField(
  detections: readonly Detection[],
  calibration: FieldCalibration | null,
  source: { width: number; height: number } | null
): Map<number, FieldPosition> {
  const out = new Map<number, FieldPosition>()
  if (!calibration || !source || source.width <= 0 || source.height <= 0) {
    return out
  }
  const h = calibration.homography as Mat3
  for (const det of detections) {
    if (det.trackId === undefined) continue
    if (det.cls !== 'player' && det.cls !== 'goalkeeper') continue
    const feet = detectionFeet(det)
    const p = applyHomography(h, [
      feet[0] * source.width,
      feet[1] * source.height,
    ])
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue
    out.set(det.trackId, [p[0], p[1]])
  }
  return out
}

/** Euclidean on-field distance in metres between two projected positions. */
export function fieldPositionDistance(
  a: FieldPosition,
  b: FieldPosition
): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1])
}
