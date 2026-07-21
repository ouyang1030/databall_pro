import { describe, expect, it, vi } from 'vitest'

import { strokeFreeForm } from './drawFreeForm'

function drawingContext() {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    strokeStyle: '',
    lineWidth: 0,
    lineCap: 'butt',
    lineJoin: 'miter',
  } as unknown as CanvasRenderingContext2D
}

const dims = { width: 100, height: 50, dpr: 1 }

describe('strokeFreeForm', () => {
  it('draws every sampled point with rounded joins', () => {
    const ctx = drawingContext()
    strokeFreeForm(
      ctx,
      [
        [0.1, 0.2],
        [0.5, 0.4],
        [0.9, 0.6],
      ],
      '#facc15',
      4,
      dims
    )

    expect(ctx.moveTo).toHaveBeenCalledWith(10, 10)
    expect(ctx.lineTo).toHaveBeenNthCalledWith(1, 50, 20)
    expect(ctx.lineTo).toHaveBeenNthCalledWith(2, 90, 30)
    expect(ctx.strokeStyle).toBe('#facc15')
    expect(ctx.lineWidth).toBe(4)
    expect(ctx.lineCap).toBe('round')
    expect(ctx.lineJoin).toBe('round')
    expect(ctx.stroke).toHaveBeenCalledOnce()
  })

  it('reveals the stroke by geometric path length', () => {
    const ctx = drawingContext()
    strokeFreeForm(
      ctx,
      [
        [0, 0],
        [0.5, 0],
        [1, 0],
      ],
      '#fff',
      2,
      dims,
      0.75
    )

    expect(ctx.lineTo).toHaveBeenNthCalledWith(1, 50, 0)
    expect(ctx.lineTo).toHaveBeenNthCalledWith(2, 75, 0)
  })

  it('ignores a gesture without a drawable segment', () => {
    const ctx = drawingContext()
    strokeFreeForm(ctx, [[0.2, 0.2]], '#fff', 2, dims)
    expect(ctx.stroke).not.toHaveBeenCalled()
  })
})
