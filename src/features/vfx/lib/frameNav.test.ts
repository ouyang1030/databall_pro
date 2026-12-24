import { describe, expect, it } from 'vitest'

import type { FrameIndex } from '@/lib/bindings'
import {
  ASSUMED_FPS,
  adjacentFrameTime,
  effectiveFps,
  frameCount,
  frameOfTime,
  presentationTimeOfFrame,
  snapMsToFramePts,
  resolveDurationSec,
  timeOfExportedPicture,
  timeOfFrame,
} from './frameNav'

const cfr25: FrameIndex = {
  fps: 25,
  count: 5,
  // 25 fps → 40 ms per frame.
  ptsMs: [0, 40, 80, 120, 160],
}

describe('frameNav with a PTS index', () => {
  it('frameOfTime returns the frame whose pts ≤ time', () => {
    expect(frameOfTime(cfr25, 0)).toBe(0)
    expect(frameOfTime(cfr25, 0.041)).toBe(1) // just past frame 1's pts
    expect(frameOfTime(cfr25, 0.079)).toBe(1) // still within frame 1's slot
    expect(frameOfTime(cfr25, 0.16)).toBe(4)
    expect(frameOfTime(cfr25, 999)).toBe(4) // clamps to last
  })

  it('timeOfFrame lands inside the target frame (not the previous)', () => {
    // Seeking to timeOfFrame(n) must map back to frame n.
    for (let n = 0; n < cfr25.ptsMs.length; n++) {
      expect(frameOfTime(cfr25, timeOfFrame(cfr25, n))).toBe(n)
    }
  })

  it('returns the exact presentation timestamp without a seek epsilon', () => {
    expect(presentationTimeOfFrame(cfr25, 3)).toBe(0.12)
  })

  it('a forward then backward step returns to the same frame', () => {
    const start = 2
    const fwd = frameOfTime(cfr25, timeOfFrame(cfr25, start + 1))
    const back = frameOfTime(cfr25, timeOfFrame(cfr25, fwd - 1))
    expect(back).toBe(start)
  })

  it('adjacentFrameTime advances by exactly one indexed frame', () => {
    const forward = adjacentFrameTime(cfr25, timeOfFrame(cfr25, 1), 1, 1)
    expect(frameOfTime(cfr25, forward)).toBe(2)
    const backward = adjacentFrameTime(cfr25, forward, -1, 1)
    expect(frameOfTime(cfr25, backward)).toBe(1)
  })

  it('frameCount is the PTS list length', () => {
    expect(frameCount(cfr25)).toBe(5)
  })
})

describe('frameNav fps fallback (no PTS list)', () => {
  const fpsOnly: FrameIndex = { fps: 50, count: 0, ptsMs: [] }

  it('uses container fps for the math', () => {
    expect(effectiveFps(fpsOnly)).toBe(50)
    expect(frameOfTime(fpsOnly, 0.1)).toBe(5) // 0.1s * 50fps
    expect(frameCount(fpsOnly)).toBeNull()
  })

  it('timeOfFrame targets the middle of the fps slot', () => {
    expect(timeOfFrame(fpsOnly, 3)).toBeCloseTo(3.5 / 50, 6)
  })

  it('uses the fps slot boundary as the presentation timestamp', () => {
    expect(presentationTimeOfFrame(fpsOnly, 3)).toBeCloseTo(3 / 50, 6)
  })

  it('adjacentFrameTime uses the fps fallback for a single-frame step', () => {
    const forward = adjacentFrameTime(fpsOnly, 0.1, 1, 1)
    expect(frameOfTime(fpsOnly, forward)).toBe(6)
  })
})

describe('frameNav with no index at all', () => {
  it('falls back to the 30 fps assumption', () => {
    expect(effectiveFps(null)).toBe(ASSUMED_FPS)
    expect(frameOfTime(null, 1)).toBe(30)
    expect(frameCount(null)).toBeNull()
  })
})

describe('snapMsToFramePts', () => {
  const index = {
    fps: 25,
    ptsMs: [0, 40, 80, 120, 160],
  } as unknown as FrameIndex

  it('snaps to the displayed frame PTS', () => {
    expect(snapMsToFramePts(index, 95)).toBe(80)
    expect(snapMsToFramePts(index, 80)).toBe(80)
    expect(snapMsToFramePts(index, 79)).toBe(40)
  })

  it('rounds when no index is available', () => {
    expect(snapMsToFramePts(null, 95.4)).toBe(95)
  })

  it('clamps negatives to zero', () => {
    expect(snapMsToFramePts(index, -10)).toBe(0)
    expect(snapMsToFramePts(null, -10)).toBe(0)
  })
})

describe('adjacentFrameTime boundaries', () => {
  it('stays on the first and last indexed frames', () => {
    expect(frameOfTime(cfr25, adjacentFrameTime(cfr25, 0, -1, 1))).toBe(0)
    expect(frameOfTime(cfr25, adjacentFrameTime(cfr25, 999, 1, 1))).toBe(4)
  })

  it('still steps when video duration metadata is not ready', () => {
    expect(frameOfTime(cfr25, adjacentFrameTime(cfr25, 0.041, 1, 0))).toBe(2)
    expect(frameOfTime(null, adjacentFrameTime(null, 0.1, 1, NaN))).toBe(4)
  })
})

// The same fixture and expectations as `export.rs`
// `pts_clock_matches_the_player_frame_mapping`: preview, clips and data
// exports must turn a frame number into the same time.
describe('presentationTimeOfFrame matches the export clock', () => {
  const vfr: FrameIndex = { fps: 30, count: 4, ptsMs: [0, 33, 70, 100] }

  it('reads indexed frames and extrapolates past the last one', () => {
    expect(presentationTimeOfFrame(vfr, 0)).toBe(0)
    expect(presentationTimeOfFrame(vfr, 2)).toBe(0.07)
    expect(presentationTimeOfFrame(vfr, 3)).toBe(0.1)
    expect(presentationTimeOfFrame(vfr, 4)).toBeCloseTo(0.1 + 1 / 30, 9)
    expect(presentationTimeOfFrame(vfr, 6)).toBeCloseTo(0.1 + 3 / 30, 9)
  })
})

describe('timeOfExportedPicture', () => {
  const pictureAt = (index: FrameIndex, n: number, fps: number) =>
    frameOfTime(
      index,
      timeOfExportedPicture(index, (n * 1000) / fps, fps) / 1000
    )
  const numbers = Array.from({ length: 40 }, (_, n) => n)

  // The same clip as `burn_in.rs`
  // `an_unevenly_timed_clip_shows_the_picture_nearest_to_each_moment`.
  it('is the picture FFmpeg shows when they do not come evenly', () => {
    const phone: FrameIndex = {
      fps: 30,
      count: 40,
      ptsMs: numbers.map(n =>
        Math.round((n / 30 + 0.012 * Math.sin(n * 2.3)) * 1000)
      ),
    }
    expect(numbers.map(n => pictureAt(phone, n, 30))).toEqual(numbers)
  })

  it('is every second picture at half the rate', () => {
    for (const rate of [60, 60_000 / 1001, 50]) {
      const clip: FrameIndex = {
        fps: rate,
        count: 80,
        ptsMs: Array.from({ length: 80 }, (_, n) =>
          Math.round((n * 1000) / rate)
        ),
      }
      expect(numbers.map(n => pictureAt(clip, n, rate / 2))).toEqual(
        numbers.map(n => n * 2)
      )
    }
  })

  it('stays at the moment itself when the picture came before it', () => {
    expect(timeOfExportedPicture(cfr25, 47, 25)).toBe(47)
    // The last picture stays on while the sound goes on.
    expect(timeOfExportedPicture(cfr25, 500, 25)).toBe(500)
    expect(timeOfExportedPicture(null, 47, 25)).toBe(47)
  })
})

describe('resolveDurationSec', () => {
  const index: FrameIndex = { fps: 25, count: 3, ptsMs: [0, 40, 80] }

  it('trusts a finite element duration', () => {
    expect(resolveDurationSec(index, 12.5)).toBe(12.5)
    expect(resolveDurationSec(null, 12.5)).toBe(12.5)
  })

  it('falls back to the end of the last indexed frame', () => {
    // A recorder-written WebM reports Infinity; the index ends at 80 ms + 40 ms.
    expect(resolveDurationSec(index, Infinity)).toBeCloseTo(0.12, 9)
    expect(resolveDurationSec(index, NaN)).toBeCloseTo(0.12, 9)
  })

  it('is unknown without a duration or a PTS list', () => {
    expect(resolveDurationSec(null, Infinity)).toBeNull()
    expect(
      resolveDurationSec({ fps: 25, count: 0, ptsMs: [] }, Infinity)
    ).toBeNull()
  })
})
