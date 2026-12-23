import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Detection } from '../types'
import type * as VideoCrops from '../lib/videoCrops'
import type { DrawSourceFrame } from './types'

const readVideoCrops = vi.hoisted(() => vi.fn())
vi.mock('../lib/videoCrops', async importOriginal => ({
  ...(await importOriginal<typeof VideoCrops>()),
  readVideoCrops,
}))

import { punchOutOccluders } from './occlusion'

const dims = { width: 960, height: 540, dpr: 1 }
const player: Detection = {
  cls: 'player',
  trackId: 1,
  conf: 1,
  bbox: [0.5, 0.4, 0.02, 0.1],
}
const ball: Detection = { cls: 'ball', conf: 1, bbox: [0.3, 0.6, 0.01, 0.02] }

const context = () =>
  ({
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    drawImage: vi.fn(),
    createRadialGradient: () => ({ addColorStop: vi.fn() }),
  }) as unknown as CanvasRenderingContext2D

let picture: DrawSourceFrame
beforeEach(() => {
  picture = {
    id: 1,
    image: document.createElement('canvas'),
    width: 1920,
    height: 1080,
  }
  readVideoCrops.mockReset()
  readVideoCrops.mockImplementation(
    (_image, _crops, sheet: VideoCrops.CropSheet) =>
      new Uint8Array(sheet.width * sheet.height * 4)
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    createImageData: (width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4),
    }),
    putImageData: vi.fn(),
  } as unknown as RenderingContext)
})

describe('punchOutOccluders', () => {
  it('cuts out everyone along the outline read from the picture', () => {
    const ctx = context()
    punchOutOccluders(ctx, [player, ball], dims, picture)
    expect(ctx.globalCompositeOperation).toBe('destination-out')
    expect(ctx.fill).not.toHaveBeenCalled()
    const calls = vi.mocked(ctx.drawImage).mock.calls as unknown as number[][]
    expect(calls).toHaveLength(2)
    // The player's cell lands on their box and the margin around it.
    const [x, y, width, height] = calls[0]!.slice(5) as [
      number,
      number,
      number,
      number,
    ]
    expect(x).toBeLessThan(0.5 * dims.width)
    expect(y).toBeLessThan(0.4 * dims.height)
    expect(x + width).toBeGreaterThan(0.52 * dims.width)
    expect(y + height).toBeGreaterThan(0.5 * dims.height)
  })

  it('uses ellipses when the picture cannot be read', () => {
    readVideoCrops.mockReturnValue(null)
    const ctx = context()
    punchOutOccluders(ctx, [player, ball], dims, picture)
    expect(ctx.drawImage).not.toHaveBeenCalled()
    expect(ctx.fill).toHaveBeenCalledTimes(2)
  })

  it('reads a picture once, and again when it or a box changes', () => {
    const draw = (id: number, detections: Detection[]) =>
      punchOutOccluders(context(), detections, dims, { ...picture, id })
    draw(1, [player])
    draw(1, [player])
    expect(readVideoCrops).toHaveBeenCalledTimes(1)
    draw(2, [player])
    expect(readVideoCrops).toHaveBeenCalledTimes(2)
    draw(2, [{ ...player, bbox: [0.51, 0.4, 0.02, 0.1] }])
    expect(readVideoCrops).toHaveBeenCalledTimes(3)
  })
})
