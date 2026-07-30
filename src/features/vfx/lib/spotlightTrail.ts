import type { FieldCalibration } from '@/lib/bindings'
import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import type { DetectionFrame, Vec2Norm } from '../types'
import { detectionFeet } from './fieldPosition'
import { fieldMToCanvas, normToFieldM } from './projection'
import { TRACK_FOLLOW_GRACE_MS } from './trackFollow'

export const DEFAULT_SPOTLIGHT_TRAIL_COLOR = '#27272a'
export const DEFAULT_SPOTLIGHT_TRAIL_DURATION_MS = 3000
export const MAX_SPOTLIGHT_TRAIL_POINTS = 64

export interface TrackTrailSample {
  tsMs: number
  feet: Vec2Norm
}

export interface SpotlightTrailPoint {
  x: number
  y: number
  /** Oldest = 0, current head = 1. */
  progress: number
}

export type SpotlightTrailSegment = readonly SpotlightTrailPoint[]

/**
 * Extract a bounded, source-time trail for one track. The first and last
 * samples are always retained when downsampling so trail age and head position
 * stay exact even for high-frame-rate clips.
 */
export function sampleTrackTrail(
  frames: readonly DetectionFrame[],
  targetMs: number,
  trackId: number,
  durationMs = DEFAULT_SPOTLIGHT_TRAIL_DURATION_MS,
  maxPoints = MAX_SPOTLIGHT_TRAIL_POINTS
): TrackTrailSample[] {
  if (
    !Number.isFinite(targetMs) ||
    !Number.isFinite(durationMs) ||
    durationMs <= 0 ||
    maxPoints < 2
  ) {
    return []
  }
  const cutoffMs = Math.max(0, targetMs - durationMs)
  const samples = frames.flatMap<TrackTrailSample>(frame => {
    if (frame.tsMs < cutoffMs || frame.tsMs > targetMs) return []
    const detection = frame.detections.find(
      item =>
        item.trackId === trackId &&
        (item.cls === 'player' || item.cls === 'goalkeeper')
    )
    return detection
      ? [{ tsMs: frame.tsMs, feet: detectionFeet(detection) }]
      : []
  })
  if (samples.length <= maxPoints) return samples

  const out: TrackTrailSample[] = []
  const lastIndex = samples.length - 1
  for (let i = 0; i < maxPoints; i += 1) {
    const index = Math.round((i * lastIndex) / (maxPoints - 1))
    const sample = samples[index]
    if (sample && sample !== out[out.length - 1]) out.push(sample)
  }
  return out
}

interface ResolveSpotlightTrailOptions {
  samples: readonly TrackTrailSample[]
  currentMs: number
  durationMs: number
  dims: VideoOverlayDimensions
  source: { width: number; height: number } | null
  currentCalibration: FieldCalibration | null
  calibrationAt?: (timeMs: number) => FieldCalibration | null
  gapMs?: number
}

/**
 * Resolve historical feet into the current canvas. With a moving-camera
 * calibration, each sample first enters pitch space at its own timestamp and
 * then reprojects through the current frame, keeping the path registered to
 * the grass. Missing calibration falls back to normalized screen space.
 */
export function resolveSpotlightTrailSegments({
  samples,
  currentMs,
  durationMs,
  dims,
  source,
  currentCalibration,
  calibrationAt,
  gapMs = TRACK_FOLLOW_GRACE_MS,
}: ResolveSpotlightTrailOptions): SpotlightTrailSegment[] {
  if (samples.length < 2 || durationMs <= 0) return []
  const cutoffMs = Math.max(0, currentMs - durationMs)
  const canStabilize =
    currentCalibration !== null &&
    calibrationAt !== undefined &&
    source !== null &&
    source.width > 0 &&
    source.height > 0

  const segments: SpotlightTrailPoint[][] = []
  let segment: SpotlightTrailPoint[] = []
  let previousTs: number | null = null

  for (const sample of samples) {
    if (sample.tsMs < cutoffMs || sample.tsMs > currentMs) continue
    if (previousTs !== null && sample.tsMs - previousTs > gapMs) {
      if (segment.length >= 2) segments.push(segment)
      segment = []
    }

    let point: [number, number] | null = null
    if (canStabilize && source && currentCalibration && calibrationAt) {
      const historicalCalibration = calibrationAt(sample.tsMs)
      if (historicalCalibration) {
        const field = normToFieldM(
          sample.feet,
          historicalCalibration.homography,
          source
        )
        if (field) {
          point = fieldMToCanvas(
            field,
            currentCalibration.inverseHomography,
            source,
            dims
          )
        }
      }
    }
    point ??= [sample.feet[0] * dims.width, sample.feet[1] * dims.height]

    segment.push({
      x: point[0],
      y: point[1],
      progress: Math.max(0, Math.min(1, (sample.tsMs - cutoffMs) / durationMs)),
    })
    previousTs = sample.tsMs
  }

  if (segment.length >= 2) segments.push(segment)
  return segments
}
