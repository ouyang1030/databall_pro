import { describe, expect, it } from 'vitest'
import { trackingGapToVideoInterval } from './gapTime'

describe('trackingGapToVideoInterval', () => {
  it('maps data time onto the video timeline with offset and drift', () => {
    expect(trackingGapToVideoInterval(20, 22, 10, 2, 30)).toEqual({
      start: 5,
      end: 6,
    })
  })

  it('clips intervals to the visible video duration', () => {
    expect(trackingGapToVideoInterval(8, 14, 10, 1, 3)).toEqual({
      start: 0,
      end: 3,
    })
  })

  it('rejects invalid drift and intervals outside the video', () => {
    expect(trackingGapToVideoInterval(1, 2, 0, 0, 30)).toBeNull()
    expect(trackingGapToVideoInterval(40, 41, 0, 1, 30)).toBeNull()
  })
})
