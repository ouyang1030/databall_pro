import { afterEach, describe, expect, it } from 'vitest'

import {
  cancelThumbnailPrefetch,
  nearestCachedThumbnail,
  pendingPrefetchCount,
  prefetchThumbnails,
  thumbnailCacheKey,
  thumbnailStripTimesMs,
} from './frameThumbnail'

describe('thumbnailCacheKey', () => {
  it('includes source, precise frame identity, output width and encoding', () => {
    expect(thumbnailCacheKey('clip-a', 100.4, 384)).toBe(
      'clip-a@frame-ms=100.400@w=384@jpeg-q=72'
    )
    expect(thumbnailCacheKey('clip-a', 100.6, 768)).toBe(
      'clip-a@frame-ms=100.600@w=768@jpeg-q=72'
    )
  })

  it('does not collide across render widths', () => {
    expect(thumbnailCacheKey('clip', 500, 384)).not.toBe(
      thumbnailCacheKey('clip', 500, 768)
    )
  })
})

describe('thumbnailStripTimesMs', () => {
  it('spreads samples evenly and keeps them off the clip edges', () => {
    expect(thumbnailStripTimesMs(1000, 4)).toEqual([125, 375, 625, 875])
  })

  it('never samples past the end of the clip', () => {
    const times = thumbnailStripTimesMs(999, 8)
    expect(Math.max(...times)).toBeLessThanOrEqual(999)
    expect(Math.min(...times)).toBeGreaterThan(0)
  })

  it('produces the requested number of samples', () => {
    expect(thumbnailStripTimesMs(60_000, 24)).toHaveLength(24)
  })

  it('returns nothing for an unknown or empty duration', () => {
    expect(thumbnailStripTimesMs(0)).toEqual([])
    expect(thumbnailStripTimesMs(Number.NaN)).toEqual([])
    expect(thumbnailStripTimesMs(-5)).toEqual([])
  })
})

describe('nearestCachedThumbnail', () => {
  it('reports nothing rather than guessing when the strip is empty', () => {
    expect(nearestCachedThumbnail('never-decoded', 500)).toBeNull()
    expect(
      nearestCachedThumbnail('never-decoded', Number.NaN, 240, 1000)
    ).toBeNull()
  })
})

describe('prefetch queue', () => {
  afterEach(() => {
    cancelThumbnailPrefetch()
  })

  it('queues every distinct frame once and dedupes repeats', () => {
    cancelThumbnailPrefetch()
    prefetchThumbnails('clip-q', [100, 200, 300])
    // One is taken by the pump immediately; the rest wait their turn.
    expect(pendingPrefetchCount()).toBe(2)
    prefetchThumbnails('clip-q', [200, 300])
    expect(pendingPrefetchCount()).toBe(2)
  })

  it('drops queued work so a clip switch does not decode the old clip', () => {
    cancelThumbnailPrefetch()
    prefetchThumbnails('clip-r', [10, 20, 30, 40])
    expect(pendingPrefetchCount()).toBeGreaterThan(0)
    cancelThumbnailPrefetch()
    expect(pendingPrefetchCount()).toBe(0)
  })

  it('ignores non-finite sample times', () => {
    cancelThumbnailPrefetch()
    prefetchThumbnails('clip-s', [Number.NaN, Number.POSITIVE_INFINITY])
    expect(pendingPrefetchCount()).toBe(0)
  })
})
