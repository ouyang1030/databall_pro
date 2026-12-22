import { describe, expect, it } from 'vitest'

import { designSpace } from './designSpace'

/** Share of the frame height a stored size of 24 covers once drawn. */
function shareOfHeight(width: number, height: number, dpr: number): number {
  return (24 * designSpace({ width, height, dpr }).scale) / height
}

describe('designSpace', () => {
  it('gives a stored size the same share of the frame in preview and export', () => {
    const preview = shareOfHeight(500, 281.25, 2)
    expect(shareOfHeight(1177, 662.0625, 2)).toBeCloseTo(preview)
    expect(shareOfHeight(1920, 1080, 1)).toBeCloseTo(preview)
    expect(shareOfHeight(3840, 2160, 1)).toBeCloseTo(preview)
  })

  it('leaves a frame at the design size as it is', () => {
    expect(designSpace({ width: 960, height: 540, dpr: 2 })).toEqual({
      scale: 1,
      dims: { width: 960, height: 540, dpr: 2 },
    })
  })

  it('counts backing-store pixels per design unit in dpr', () => {
    expect(designSpace({ width: 3840, height: 2160, dpr: 1 }).dims.dpr).toBe(4)
    expect(designSpace({ width: 480, height: 270, dpr: 2 }).dims.dpr).toBe(1)
  })

  it('fits a panoramic frame by its height and a portrait one by its width', () => {
    expect(designSpace({ width: 3840, height: 1080, dpr: 1 }).scale).toBe(2)
    expect(designSpace({ width: 1080, height: 1920, dpr: 1 }).scale).toBe(1.125)
  })

  it('does not divide by a canvas that has no size yet', () => {
    const empty = { width: 0, height: 0, dpr: 2 }
    expect(designSpace(empty)).toEqual({ scale: 1, dims: empty })
  })
})
