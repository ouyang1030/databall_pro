import { describe, expect, it } from 'vitest'

import type { FrameIndex } from '@/lib/bindings'
import {
  adjacentFrameTime,
  frameOfTime,
  snapMsToFramePts,
  timeOfFrame,
} from './frameNav'

// Expected PTS values decoded from the lossless media files under
// src-tauri/tests/fixtures/frame_index. Rust tests independently run those
// files through the production FFmpeg showinfo parser.
const fixtures: Record<string, FrameIndex> = {
  'cfr-24.mkv': {
    fps: 24,
    count: 8,
    ptsMs: [0, 42, 83, 125, 167, 208, 250, 292],
  },
  'cfr-25.mkv': {
    fps: 25,
    count: 8,
    ptsMs: [0, 40, 80, 120, 160, 200, 240, 280],
  },
  'cfr-2997.mkv': {
    fps: 30_000 / 1001,
    count: 8,
    ptsMs: [0, 33, 67, 100, 133, 167, 200, 234],
  },
  'cfr-60.mkv': {
    fps: 60,
    count: 8,
    ptsMs: [0, 17, 33, 50, 67, 83, 100, 117],
  },
  'vfr.mkv': {
    fps: 30,
    count: 6,
    ptsMs: [0, 33, 100, 233, 267, 467],
  },
}

describe('frame navigation across real-media fixture PTS', () => {
  it.each(Object.entries(fixtures))(
    '%s keeps playback, scrub and adjacent-frame navigation on indexed PTS',
    (_name, index) => {
      for (let frame = 0; frame < index.ptsMs.length; frame += 1) {
        const ptsMs = index.ptsMs[frame]!
        expect(frameOfTime(index, timeOfFrame(index, frame))).toBe(frame)
        expect(snapMsToFramePts(index, ptsMs + 0.4)).toBe(ptsMs)

        const nextPtsMs = index.ptsMs[frame + 1]
        if (nextPtsMs === undefined) continue
        // frameOfTime intentionally carries a 0.5 ms rounding tolerance, so
        // stay just beyond that boundary while simulating an in-frame scrub.
        const scrubInsideFrameSec = (nextPtsMs - 0.6) / 1000
        expect(frameOfTime(index, scrubInsideFrameSec)).toBe(frame)
        expect(
          frameOfTime(
            index,
            adjacentFrameTime(index, ptsMs / 1000, 1, Number.POSITIVE_INFINITY)
          )
        ).toBe(frame + 1)
      }
    }
  )

  it('preserves VFR gaps instead of replacing them with nominal 30 fps steps', () => {
    const index = fixtures['vfr.mkv']!
    expect(adjacentFrameTime(index, 0.1, 1, 1)).toBeCloseTo(0.235)
    expect(adjacentFrameTime(index, 0.233, 1, 1)).toBeCloseTo(0.269)
  })
})
