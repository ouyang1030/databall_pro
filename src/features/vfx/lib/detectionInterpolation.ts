import type { Detection, DetectionFrame } from '../types'
import { TRACK_FOLLOW_GRACE_MS } from './trackFollow'

/**
 * The boxes at `timeMs`, between two samples of the tracker.
 *
 * It looks at every second frame or fewer. Taken from the last sample, the
 * boxes lag behind the picture on the frames in between, while the anchor an
 * effect follows (`resolveTrackFollowAnchor`) has already moved on.
 */
export function interpolateDetections(
  before: DetectionFrame,
  after: DetectionFrame,
  timeMs: number
): DetectionFrame {
  const span = after.tsMs - before.tsMs
  if (span <= 0 || span > TRACK_FOLLOW_GRACE_MS) return before
  const t = Math.min(1, Math.max(0, (timeMs - before.tsMs) / span))
  if (t === 0) return before
  return {
    ...before,
    detections: before.detections.map(detection => {
      const next = sameObject(detection, before, after)
      if (!next) return detection
      const at = (i: 0 | 1 | 2 | 3) =>
        detection.bbox[i] + (next.bbox[i] - detection.bbox[i]) * t
      return { ...detection, bbox: [at(0), at(1), at(2), at(3)] as const }
    }),
  }
}

/** Where `detection` is in the next sample. The ball loses its track id easily,
 *  but there is only one. */
function sameObject(
  detection: Detection,
  before: DetectionFrame,
  after: DetectionFrame
): Detection | undefined {
  const tracked = after.detections.find(
    other =>
      detection.trackId !== undefined && other.trackId === detection.trackId
  )
  if (tracked || detection.cls !== 'ball') return tracked
  const balls = after.detections.filter(other => other.cls === 'ball')
  const alone =
    before.detections.filter(other => other.cls === 'ball').length === 1
  return alone && balls.length === 1 ? balls[0] : undefined
}
