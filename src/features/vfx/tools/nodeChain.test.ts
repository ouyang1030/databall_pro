import { describe, expect, it, vi } from 'vitest'

import { drawNodeHandles, NODE_HANDLE_RADIUS_PX } from './nodeChain'

function drawingContext(): CanvasRenderingContext2D {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
  } as unknown as CanvasRenderingContext2D
}

describe('drawNodeHandles', () => {
  it('draws smaller circular node markers without square geometry', () => {
    const ctx = drawingContext()

    drawNodeHandles(ctx, [[0.25, 0.5]], {
      width: 200,
      height: 100,
      dpr: 1,
    })

    expect(NODE_HANDLE_RADIUS_PX).toBe(4)
    expect(ctx.arc).toHaveBeenCalledWith(
      50,
      50,
      NODE_HANDLE_RADIUS_PX,
      0,
      Math.PI * 2
    )
    expect(ctx.fillRect).not.toHaveBeenCalled()
    expect(ctx.strokeRect).not.toHaveBeenCalled()
  })
})
