import { describe, expect, it, vi } from 'vitest'

import type { FormationAreaEffect } from '../types'
import { drawFormationArea } from './drawFormationArea'

function drawingContext(): CanvasRenderingContext2D {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    clip: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: '',
    lineCap: '',
    shadowColor: '',
    shadowBlur: 0,
  } as unknown as CanvasRenderingContext2D
}

const effect: FormationAreaEffect = {
  id: 'formation',
  kind: 'formationArea',
  nodes: [
    { center: [0.2, 0.8] },
    { center: [0.5, 0.2] },
    { center: [0.8, 0.8] },
  ],
  color: '#ef4444',
  radiusM: 1.5,
  ringStyle: 'rise-shadow',
}

const baseContext = {
  dims: { width: 100, height: 100, dpr: 1 },
  currentMs: 2000,
  video: null,
  source: null,
  calibration: null,
  detections: [],
}

describe('drawFormationArea fill generation', () => {
  it('starts the fill collapsed at the resolved polygon centre', () => {
    const ctx = drawingContext()

    drawFormationArea(ctx, effect, { ...baseContext, reveal: 0 })

    // The first path is the finished outline the growing fill is clipped to.
    expect(ctx.clip).toHaveBeenCalledOnce()
    expect(vi.mocked(ctx.moveTo).mock.calls[1]).toEqual([50, 60])
    expect(vi.mocked(ctx.lineTo).mock.calls[2]).toEqual([50, 60])
    expect(vi.mocked(ctx.lineTo).mock.calls[3]).toEqual([50, 60])
  })

  it('expands the fill halfway while leaving the final rings above it', () => {
    const ctx = drawingContext()

    drawFormationArea(ctx, effect, { ...baseContext, reveal: 0.5 })

    expect(vi.mocked(ctx.moveTo).mock.calls[1]).toEqual([35, 70])
    expect(vi.mocked(ctx.lineTo).mock.calls[2]).toEqual([50, 40])
    expect(vi.mocked(ctx.lineTo).mock.calls[3]).toEqual([65, 70])
    expect(ctx.fill).toHaveBeenCalled()
    expect(ctx.ellipse).toHaveBeenCalled()
  })
})
