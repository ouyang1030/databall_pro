import { describe, expect, it, vi } from 'vitest'

import type { VisionConeEffect } from '../types'
import { SHINE_PERIOD_MS } from './drawShine'
import { drawVisionCone } from './drawVisionCone'

function drawingContext() {
  const gradient = { addColorStop: vi.fn() }
  return {
    ctx: {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      createLinearGradient: vi.fn(() => gradient),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      shadowColor: '',
      shadowBlur: 0,
      globalAlpha: 1,
    } as unknown as CanvasRenderingContext2D,
    gradient,
  }
}

const effect: VisionConeEffect = {
  id: 'vision',
  kind: 'visionCone',
  apex: [0.1, 0.2],
  left: [0.5, 0.6],
  right: [0.9, 0.6],
  color: '#ef4444',
}

const baseContext = {
  dims: { width: 100, height: 100, dpr: 1 },
  currentMs: 0,
  animationMs: 500,
  video: null,
  source: null,
  calibration: null,
  detections: [],
}

describe('drawVisionCone reveal', () => {
  it('draws nothing at the zero-length reveal frame', () => {
    const { ctx } = drawingContext()

    drawVisionCone(ctx, effect, { ...baseContext, reveal: 0 })

    expect(ctx.fill).not.toHaveBeenCalled()
    expect(ctx.stroke).not.toHaveBeenCalled()
  })

  it('fans both far endpoints out from the apex', () => {
    const { ctx } = drawingContext()

    drawVisionCone(ctx, effect, { ...baseContext, reveal: 0.5 })

    const lineTo = vi.mocked(ctx.lineTo)
    expect(lineTo.mock.calls[0]).toEqual([30, 40])
    expect(lineTo.mock.calls[1]).toEqual([50, 40])
  })

  it('finishes at the persisted endpoints', () => {
    const { ctx } = drawingContext()

    drawVisionCone(ctx, effect, { ...baseContext, reveal: 1 })

    const lineTo = vi.mocked(ctx.lineTo)
    expect(lineTo.mock.calls[0]).toEqual([50, 60])
    expect(lineTo.mock.calls[1]).toEqual([90, 60])
    expect(ctx.lineWidth).toBe(2)
  })
})

describe('drawVisionCone sweep', () => {
  /** Opacity of the sweeping band's gradient stop at `animationMs`. */
  function bandAlpha(animationMs: number): number {
    const { ctx, gradient } = drawingContext()
    drawVisionCone(ctx, effect, { ...baseContext, animationMs })
    const color = String(vi.mocked(gradient.addColorStop).mock.calls[1]?.[1])
    return Number(/([\d.]+)\)$/.exec(color)?.[1])
  }

  it('is bright midway and gone where the loop restarts', () => {
    expect(bandAlpha(SHINE_PERIOD_MS / 2)).toBeCloseTo(0.5)
    // At both ends the stop has the opacity of the resting veil there.
    expect(bandAlpha(SHINE_PERIOD_MS - 1)).toBeCloseTo(0.14, 2)
    expect(bandAlpha(0)).toBeCloseTo(0.05, 2)
  })
})
