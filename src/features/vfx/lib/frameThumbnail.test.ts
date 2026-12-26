import { afterEach, describe, expect, it, vi } from 'vitest'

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

describe('thumbnail decoding', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  async function decoder() {
    vi.resetModules()
    const api = await import('./frameThumbnail')
    const src = vi
      .spyOn(HTMLMediaElement.prototype, 'src', 'set')
      .mockImplementation(function (this: HTMLMediaElement) {
        queueMicrotask(() => this.dispatchEvent(new Event('loadedmetadata')))
      })
    const seek = vi
      .spyOn(HTMLMediaElement.prototype, 'currentTime', 'set')
      .mockImplementation(function (this: HTMLMediaElement) {
        queueMicrotask(() => this.dispatchEvent(new Event('seeked')))
      })
    const width = vi
      .spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get')
      .mockReturnValue(1600)
    vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(
      900
    )
    const drawImage = vi.fn()
    const ctx = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ drawImage } as never)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(
      () => 'jpeg-' + drawImage.mock.calls.length
    )
    return { ...api, src, seek, width, drawImage, ctx }
  }

  it('shares in-flight seeks and only serves the nearest frame within tolerance', async () => {
    const {
      captureThumbnail: capture,
      nearestCachedThumbnail: nearest,
      seek,
      src,
      drawImage,
    } = await decoder()
    expect(
      await Promise.all([capture('a', 100, 160), capture('a', 100, 160)])
    ).toEqual(['jpeg-1', 'jpeg-1'])
    expect(await capture('a', 100, 160)).toBe('jpeg-1')
    expect(seek).toHaveBeenCalledTimes(1)
    expect(seek).toHaveBeenCalledWith(0.102)
    expect(drawImage).toHaveBeenCalledWith(
      expect.any(HTMLVideoElement),
      0,
      0,
      160,
      90
    )
    await capture('a', 200, 160)
    expect(src).toHaveBeenCalledTimes(1)
    expect(nearest('a', 190, 160, 10)).toBe('jpeg-2')
    expect(nearest('a', 110, 160)).toBe('jpeg-1')
    expect(nearest('a', NaN, 160)).toBeNull()
    expect(nearest('a', 190, 160, 9)).toBeNull()
    expect(nearest('a', 190, 320)).toBeNull()
  })

  it('retries a failed source and skips undrawable frames without blocking later seeks', async () => {
    const { captureThumbnail: capture, src, width, ctx } = await decoder()
    src.mockImplementationOnce(function (this: HTMLMediaElement) {
      queueMicrotask(() => this.dispatchEvent(new Event('error')))
    })
    expect(await capture('a', 10)).toBeNull()
    width.mockReturnValueOnce(0)
    expect(await capture('a', 10)).toBeNull()
    ctx.mockReturnValueOnce(null)
    expect(await capture('a', 10)).toBeNull()
    expect(await capture('a', 10)).toBe('jpeg-1')
    expect(src).toHaveBeenCalledTimes(2)
  })

  it('removes evicted frames from the nearest-frame lookup, including an entire old clip', async () => {
    const { captureThumbnail: capture, nearestCachedThumbnail: nearest } =
      await decoder()
    await capture('old', 0, 160)
    for (let i = 0; i < 121; i++) await capture('new', i, 160)
    expect(nearest('old', 0, 160)).toBeNull()
    expect(nearest('new', 0, 160, 0)).toBeNull()
    expect(nearest('new', 0, 160)).toBe('jpeg-3')
  })

  it('resumes prefetch after a timed out seek and skips cached samples', async () => {
    const {
      seek,
      prefetchThumbnails: prefetch,
      cachedThumbnail: cached,
    } = await decoder()
    vi.useFakeTimers()
    seek.mockImplementationOnce(() => {})
    prefetch('a', [10, 20, 30], 160)
    await vi.runAllTimersAsync()
    expect(cached('a', 10, 160)).toBeNull()
    expect(cached('a', 30, 160)).toBe('jpeg-2')
    prefetch('a', [20, 30], 160)
    expect(seek).toHaveBeenCalledTimes(3)
  })
})
