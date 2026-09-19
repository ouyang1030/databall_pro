import { describe, expect, it } from 'vitest'

import {
  AI_DETECTION_WINDOW_MS,
  DetectionWindowCache,
  detectionWindowRange,
} from './detectionWindowCache'

interface Frame {
  frameIdx: number
  tsMs: number
}

const frame = (frameIdx: number, tsMs: number): Frame => ({
  frameIdx,
  tsMs,
})

describe('DetectionWindowCache', () => {
  it('returns an overlapped current window and adjacent prefetch', () => {
    expect(detectionWindowRange(1)).toEqual({
      index: 1,
      startMs: 26_000,
      endMs: 64_000,
    })
    const cache = new DetectionWindowCache<Frame>()
    expect(cache.activate(31_000).map(range => range.index)).toEqual([1, 2])
  })

  it('evicts distant windows after a seek', () => {
    const cache = new DetectionWindowCache<Frame>()
    cache.activate(0)
    cache.put(0, [frame(0, 0)])
    cache.put(1, [frame(900, AI_DETECTION_WINDOW_MS)])

    cache.activate(95_000)
    cache.put(3, [frame(2_850, 95_000)])
    cache.put(4, [frame(3_600, 120_000)])

    expect(cache.residentWindowCount()).toBe(2)
    expect(cache.frames().map(value => value.frameIdx)).toEqual([2_850, 3_600])
  })

  it('deduplicates overlap and keeps live frames only near the playhead', () => {
    const cache = new DetectionWindowCache<Frame>()
    cache.activate(30_000)
    cache.put(0, [frame(1, 29_999)])
    cache.put(1, [frame(1, 29_999), frame(2, 30_033)])

    expect(cache.frames().map(value => value.frameIdx)).toEqual([1, 2])
    expect(cache.mergeLive(frame(3, 31_000))).toBe(true)
    expect(cache.mergeLive(frame(99, 180_000))).toBe(false)
  })
})

describe('DetectionWindowCache.frames is rebuilt only when frames change', () => {
  it('returns the same array until a window is put, evicted or cleared', () => {
    const cache = new DetectionWindowCache<{ frameIdx: number; tsMs: number }>()
    cache.activate(0)
    cache.put(0, [{ frameIdx: 1, tsMs: 40 }])
    const first = cache.frames()
    expect(cache.frames()).toBe(first)
    cache.put(0, [
      { frameIdx: 1, tsMs: 40 },
      { frameIdx: 2, tsMs: 80 },
    ])
    const second = cache.frames()
    expect(second).not.toBe(first)
    expect(second.map(f => f.frameIdx)).toEqual([1, 2])
    cache.clear()
    expect(cache.frames()).toEqual([])
  })
})
