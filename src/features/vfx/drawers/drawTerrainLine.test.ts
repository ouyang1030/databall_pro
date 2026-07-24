import { describe, expect, it, vi } from 'vitest'

import type { TerrainLineEffect } from '../types'
import { drawTerrainLine } from './drawTerrainLine'

function drawingContext() {
  const gradient = { addColorStop: vi.fn() }
  return {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    clip: vi.fn(),
    createLinearGradient: vi.fn(() => gradient),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    globalAlpha: 1,
  } as unknown as CanvasRenderingContext2D
}

const effect: TerrainLineEffect = {
  id: 'terrain',
  kind: 'terrainLine',
  a: [0.1, 0.5],
  b: [0.9, 0.5],
  color: '#ef4444',
  width: 4,
}

const baseContext = {
  dims: { width: 100, height: 100, dpr: 1 },
  currentMs: 0,
  video: null,
  source: null,
  calibration: null,
  detections: [],
}

describe('drawTerrainLine reveal', () => {
  it('draws nothing at reveal zero', () => {
    const ctx = drawingContext()

    drawTerrainLine(ctx, effect, { ...baseContext, reveal: 0 })

    expect(ctx.fill).not.toHaveBeenCalled()
    expect(ctx.stroke).not.toHaveBeenCalled()
  })

  it('grows the stroke before opening the shaded veil', () => {
    const ctx = drawingContext()

    drawTerrainLine(ctx, effect, { ...baseContext, reveal: 0.2 })

    expect(ctx.fill).not.toHaveBeenCalled()
    expect(ctx.stroke).toHaveBeenCalledTimes(2)
    expect(vi.mocked(ctx.lineTo).mock.calls.at(-1)?.[0]).toBeCloseTo(39.0909, 4)
    expect(vi.mocked(ctx.lineTo).mock.calls.at(-1)?.[1]).toBe(50)
  })

  it('expands the veil and finishes the stroke at B', () => {
    const ctx = drawingContext()

    drawTerrainLine(ctx, effect, { ...baseContext, reveal: 1 })

    expect(ctx.fill).toHaveBeenCalledTimes(1)
    expect(ctx.stroke).toHaveBeenCalledTimes(2)
    expect(vi.mocked(ctx.lineTo).mock.calls.at(-1)).toEqual([90, 50])
  })
})
