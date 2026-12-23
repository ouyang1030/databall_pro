import { describe, expect, it } from 'vitest'

import type { Detection, DetectionFrame } from '../types'
import { interpolateDetections } from './detectionInterpolation'

const at = (
  x: number,
  trackId?: number,
  cls: Detection['cls'] = 'player'
): Detection => ({ cls, trackId, conf: 1, bbox: [x, 0.4, 0.02, 0.1] })

const frame = (tsMs: number, ...detections: Detection[]): DetectionFrame => ({
  frameIdx: tsMs / 40,
  tsMs,
  detections,
})
const xs = (value: DetectionFrame) => value.detections.map(d => d.bbox[0])

describe('interpolateDetections', () => {
  it('moves each player towards their next box', () => {
    const before = frame(1000, at(0.2, 7), at(0.5, 9))
    const after = frame(1080, at(0.6, 9), at(0.3, 7))
    const between = interpolateDetections(before, after, 1040)
    expect(xs(between)[0]).toBeCloseTo(0.25)
    expect(xs(between)[1]).toBeCloseTo(0.55)
    expect(between.detections.map(d => d.trackId)).toEqual([7, 9])
  })

  it('leaves a player alone who is not in the next sample', () => {
    const before = frame(1000, at(0.2, 7))
    expect(
      xs(interpolateDetections(before, frame(1080, at(0.8, 8)), 1040))
    ).toEqual([0.2])
  })

  it('does not move boxes across a long gap', () => {
    const before = frame(1000, at(0.2, 7))
    expect(
      xs(interpolateDetections(before, frame(3000, at(0.8, 7)), 2000))
    ).toEqual([0.2])
  })

  it('follows the ball without a track id while there is only one', () => {
    const before = frame(1000, at(0.2, undefined, 'ball'))
    const one = frame(1080, at(0.4, undefined, 'ball'))
    const two = frame(
      1080,
      at(0.4, undefined, 'ball'),
      at(0.9, undefined, 'ball')
    )
    expect(xs(interpolateDetections(before, one, 1040))[0]).toBeCloseTo(0.3)
    expect(xs(interpolateDetections(before, two, 1040))).toEqual([0.2])
  })
})
