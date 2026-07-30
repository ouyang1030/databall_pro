import { describe, expect, it } from 'vitest'

import type { FieldCalibration } from '@/lib/bindings'
import type { DetectionFrame } from '../types'
import {
  resolveSpotlightTrailSegments,
  sampleTrackTrail,
} from './spotlightTrail'

function frame(tsMs: number, x: number, trackId = 7): DetectionFrame {
  return {
    frameIdx: tsMs / 100,
    tsMs,
    detections: [
      {
        trackId,
        cls: 'player',
        bbox: [x - 0.05, 0.4, 0.1, 0.2],
        conf: 0.9,
      },
    ],
  }
}

const calibration = (
  homography: FieldCalibration['homography'],
  inverseHomography: FieldCalibration['inverseHomography']
) => ({ homography, inverseHomography }) as unknown as FieldCalibration

describe('spotlight trail sampling', () => {
  it('keeps only the previous three source-time seconds by default', () => {
    const samples = sampleTrackTrail(
      [
        frame(0, 0.1),
        frame(999, 0.2),
        frame(1000, 0.3),
        frame(3000, 0.7),
        frame(3001, 0.8),
      ],
      3000,
      7
    )
    expect(samples.map(sample => sample.tsMs)).toEqual([0, 999, 1000, 3000])
  })

  it('caps dense trails while retaining their first and last samples', () => {
    const frames = Array.from({ length: 101 }, (_, index) =>
      frame(index * 20, index / 100)
    )
    const samples = sampleTrackTrail(frames, 2000, 7, 2000, 8)
    expect(samples).toHaveLength(8)
    expect(samples[0]?.tsMs).toBe(0)
    expect(samples.at(-1)?.tsMs).toBe(2000)
  })

  it('ignores non-player detections with the same track id', () => {
    const ball = frame(1000, 0.5)
    ball.detections = [{ ...ball.detections[0]!, cls: 'ball' }]
    expect(sampleTrackTrail([ball], 1000, 7)).toEqual([])
  })
})

describe('spotlight trail projection', () => {
  it('splits the path at a tracking gap', () => {
    const segments = resolveSpotlightTrailSegments({
      samples: [
        { tsMs: 0, feet: [0.1, 0.5] },
        { tsMs: 100, feet: [0.2, 0.5] },
        { tsMs: 800, feet: [0.3, 0.5] },
        { tsMs: 900, feet: [0.4, 0.5] },
      ],
      currentMs: 1000,
      durationMs: 2000,
      dims: { width: 100, height: 100, dpr: 1 },
      source: null,
      currentCalibration: null,
    })
    expect(segments).toHaveLength(2)
    expect(segments.map(segment => segment.length)).toEqual([2, 2])
  })

  it('reprojects historical feet through the current camera calibration', () => {
    const historical = calibration(
      [1, 0, 0, 0, 1, 0, 0, 0, 1],
      [1, 0, 0, 0, 1, 0, 0, 0, 1]
    )
    const current = calibration(
      [1, 0, -10, 0, 1, 0, 0, 0, 1],
      [1, 0, 10, 0, 1, 0, 0, 0, 1]
    )
    const segments = resolveSpotlightTrailSegments({
      samples: [
        { tsMs: 600, feet: [0.1, 0.5] },
        { tsMs: 1000, feet: [0.2, 0.5] },
      ],
      currentMs: 1000,
      durationMs: 2000,
      dims: { width: 100, height: 100, dpr: 1 },
      source: { width: 100, height: 100 },
      currentCalibration: current,
      calibrationAt: () => historical,
    })
    expect(segments[0]?.[0]?.x).toBeCloseTo(20)
    expect(segments[0]?.[1]?.x).toBeCloseTo(30)
  })
})
