import type { DetectionFrame, Vec2Norm } from '../types'
import { detectionFeet } from './fieldPosition'

export const TRACK_FOLLOW_GRACE_MS = 500

export interface TrackFollowAnchor {
  feet: Vec2Norm
  /** Multiplier used while holding the last position through a short gap. */
  opacity: number
}

interface TrackSample {
  timeMs: number
  feet: Vec2Norm
}

/**
 * Smoothly resolve a player's feet at an arbitrary source timestamp. Adjacent
 * detections interpolate, while a missing track holds its last position and
 * fades over a short grace window instead of making the bound effect flicker.
 */
export function resolveTrackFollowAnchor(
  frames: readonly DetectionFrame[],
  targetMs: number,
  trackId: number,
  graceMs = TRACK_FOLLOW_GRACE_MS
): TrackFollowAnchor | null {
  if (!Number.isFinite(targetMs) || graceMs <= 0) return null
  let previous: TrackSample | null = null
  let next: TrackSample | null = null

  for (const frame of frames) {
    const detection = frame.detections.find(item => item.trackId === trackId)
    if (!detection) continue
    const sample = { timeMs: frame.tsMs, feet: detectionFeet(detection) }
    if (frame.tsMs <= targetMs) previous = sample
    if (frame.tsMs >= targetMs) {
      next = sample
      break
    }
  }

  if (!previous) return null
  if (next && next.timeMs === previous.timeMs) {
    return { feet: previous.feet, opacity: 1 }
  }

  if (next && next.timeMs - previous.timeMs <= graceMs) {
    const span = next.timeMs - previous.timeMs
    const t = span > 0 ? (targetMs - previous.timeMs) / span : 0
    return {
      feet: [
        previous.feet[0] + (next.feet[0] - previous.feet[0]) * t,
        previous.feet[1] + (next.feet[1] - previous.feet[1]) * t,
      ],
      opacity: 1,
    }
  }

  const ageMs = targetMs - previous.timeMs
  if (ageMs >= graceMs) return null
  return {
    feet: previous.feet,
    opacity: Math.max(0, 1 - ageMs / graceMs),
  }
}
