import { describe, expect, it } from 'vitest'

import type { FieldCalibration } from '@/lib/bindings'
import { fieldMToCanvas, type Homography } from '../lib/projection'
import { groundRing } from './groundRing'

const source = { width: 1920, height: 1080 }
const dims = { width: 960, height: 540, dpr: 1 }

/** A camera behind the near touchline, 30 m up, looking at the centre spot. */
function camera(): { fieldToPixel: Homography; calibration: FieldCalibration } {
  const drop = 30 / Math.hypot(76, 30)
  const along = 76 / Math.hypot(76, 30)
  const focal = 2500
  // Right is +x, down the picture is towards the camera (−y on the pitch).
  const depth = [0, along, along * 42 + drop * 30] as const
  const down = [0, -drop, -drop * 42 + along * 30] as const
  const fieldToPixel: Homography = [
    focal,
    960 * depth[1],
    960 * depth[2] - focal * 52.5,
    0,
    focal * down[1] + 540 * depth[1],
    focal * down[2] + 540 * depth[2],
    0,
    depth[1],
    depth[2],
  ]
  const [a, b, c, d, e, f, g, h, i] = fieldToPixel
  const pixelToField = [
    e * i - f * h,
    c * h - b * i,
    b * f - c * e,
    f * g - d * i,
    a * i - c * g,
    c * d - a * f,
    d * h - e * g,
    b * g - a * h,
    a * e - b * d,
  ]
  return {
    fieldToPixel,
    calibration: {
      homography: pixelToField,
      inverseHomography: fieldToPixel,
    } as unknown as FieldCalibration,
  }
}

describe('groundRing', () => {
  const { fieldToPixel, calibration } = camera()
  const dctx = { dims, calibration, source, video: null }
  const pixel = (x: number, y: number) =>
    fieldMToCanvas([x, y], fieldToPixel, source, dims) ?? [NaN, NaN]
  const ringAt = (x: number, y: number, radiusM: number) => {
    const [u, v] = pixel(x, y)
    return groundRing([u / dims.width, v / dims.height], radiusM, dctx)
  }

  it.each([
    ['near', 40, 6],
    ['far', 70, 62],
  ])('covers the circle on the pitch: %s', (_, x, y) => {
    const ring = ringAt(x, y, 1.5)
    const outline = Array.from({ length: 360 }, (_, degree) => {
      const angle = (degree * Math.PI) / 180
      return pixel(x + 1.5 * Math.cos(angle), y + 1.5 * Math.sin(angle))
    })
    const half = (axis: 0 | 1) => {
      const values = outline.map(point => point[axis])
      return (Math.max(...values) - Math.min(...values)) / 2
    }
    expect(ring.rx / half(0)).toBeCloseTo(1, 1)
    expect(ring.ry / half(1)).toBeCloseTo(1, 1)
  })

  it('is smaller and flatter far from the camera', () => {
    const near = ringAt(52.5, 4, 1.5)
    const far = ringAt(52.5, 64, 1.5)
    expect(far.rx).toBeLessThan(near.rx)
    expect(far.ry / far.rx).toBeLessThan(near.ry / near.rx)
  })

  it('has a size on screen without a calibration', () => {
    const ring = groundRing([0.5, 0.5], 1.5, { ...dctx, calibration: null })
    expect(ring.rx).toBeCloseTo(24.3)
    expect(ring.ry).toBeLessThan(ring.rx)
  })

  it('takes the same share of the frame at every canvas size', () => {
    const large = { ...dctx, dims: { width: 3840, height: 2160, dpr: 1 } }
    // Both the smallest and the largest ring: the limits scale as well.
    for (const radiusM of [0.01, 1.5, 100]) {
      const ring = groundRing([0.5, 0.5], radiusM, dctx)
      expect(groundRing([0.5, 0.5], radiusM, large).rx / 4).toBeCloseTo(ring.rx)
    }
  })

  it('stays visible and within the frame', () => {
    expect(groundRing([0.5, 0.5], 0.01, dctx).size).toBeCloseTo(4.05)
    expect(groundRing([0.5, 0.5], 100, dctx).rx).toBeCloseTo(135)
  })
})
