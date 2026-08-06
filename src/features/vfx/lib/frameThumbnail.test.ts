import { describe, expect, it } from 'vitest'

import { thumbnailCacheKey } from './frameThumbnail'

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
