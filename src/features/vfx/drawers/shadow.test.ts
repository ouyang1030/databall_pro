import { describe, expect, it } from 'vitest'

import { designSpace } from '../lib/designSpace'
import { clearShadow, setShadow } from './shadow'

describe('setShadow', () => {
  it('grows with the drawing, which the canvas does not do for shadows', () => {
    const blurAt = (width: number, height: number, dpr: number) => {
      const ctx = {} as CanvasRenderingContext2D
      setShadow(ctx, designSpace({ width, height, dpr }).dims, {
        color: '#000',
        blur: 6,
        offsetY: 2,
      })
      return [ctx.shadowBlur, ctx.shadowOffsetY]
    }
    expect(blurAt(1920, 1080, 1)).toEqual([6, 2])
    expect(blurAt(3840, 2160, 1)).toEqual([12, 4])
    // A 2× preview has the backing store of a 1080p export.
    expect(blurAt(960, 540, 2)).toEqual([6, 2])
  })

  it('clears every part of the shadow', () => {
    const ctx = {} as CanvasRenderingContext2D
    setShadow(ctx, { dpr: 1 }, { color: '#000', blur: 6, offsetX: 1 })
    clearShadow(ctx)
    expect(ctx).toMatchObject({
      shadowColor: 'transparent',
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
    })
  })
})
