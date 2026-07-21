import { describe, expect, it } from 'vitest'

import type { DetectionFrame } from '../types'
import { resolveTrackFollowAnchor } from './trackFollow'

const frame = (
  tsMs: number,
  x: number,
  trackId: number | null = 7
): DetectionFrame => ({
  frameIdx: Math.round(tsMs / 40),
  tsMs,
  detections:
    trackId === null
      ? []
      : [
          {
            trackId,
            cls: 'player',
            bbox: [x, 0.3, 0.1, 0.4],
            conf: 0.9,
          },
        ],
})

describe('resolveTrackFollowAnchor', () => {
  it('interpolates smoothly between processed tracking frames', () => {
    const anchor = resolveTrackFollowAnchor(
      [frame(0, 0.1), frame(100, 0.3)],
      50,
      7
    )
    expect(anchor?.feet[0]).toBeCloseTo(0.25)
    expect(anchor?.feet[1]).toBeCloseTo(0.7)
    expect(anchor?.opacity).toBe(1)
  })

  it('holds and fades the last position through a brief loss', () => {
    const anchor = resolveTrackFollowAnchor(
      [frame(0, 0.1), frame(300, 0, null)],
      250,
      7
    )
    expect(anchor?.feet).toEqual([0.15000000000000002, 0.7])
    expect(anchor?.opacity).toBeCloseTo(0.5)
  })

  it('hides after the grace window and resumes on reappearance', () => {
    const frames = [frame(0, 0.1), frame(700, 0.5)]
    expect(resolveTrackFollowAnchor(frames, 550, 7)).toBeNull()
    expect(resolveTrackFollowAnchor(frames, 700, 7)).toEqual({
      feet: [0.55, 0.7],
      opacity: 1,
    })
  })
})
