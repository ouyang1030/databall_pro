import { describe, expect, it, vi } from 'vitest'

import { drawTrackedPlayerRing } from './drawTrackedPlayerRing'
import { uncalibratedRing } from './groundRing'
import type { DrawContext } from './types'

function context() {
  const radialStops: [number, string][] = []
  const linearStops: [number, string][] = []
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    createRadialGradient: vi.fn(() => ({
      addColorStop: (offset: number, color: string) =>
        radialStops.push([offset, color]),
    })),
    createLinearGradient: vi.fn(() => ({
      addColorStop: (offset: number, color: string) =>
        linearStops.push([offset, color]),
    })),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: '',
    shadowColor: '',
    shadowBlur: 0,
  } as unknown as CanvasRenderingContext2D
  return { ctx, radialStops, linearStops }
}

const dctx: DrawContext = {
  dims: { width: 200, height: 100, dpr: 1 },
  currentMs: 1000,
  video: null,
  source: null,
  calibration: null,
  detections: [],
}

describe('drawTrackedPlayerRing rise-shadow', () => {
  it('draws the completed shadow and split contour', () => {
    const { ctx, radialStops } = context()
    drawTrackedPlayerRing(
      ctx,
      {
        center: [0.5, 0.8],
        ring: uncalibratedRing(14),
        color: '#ef4444',
        style: 'rise-shadow',
      },
      dctx
    )

    expect(ctx.fill).toHaveBeenCalledOnce()
    expect(ctx.stroke).toHaveBeenCalledTimes(2)
    expect(radialStops.some(([, color]) => color.includes('239, 68, 68'))).toBe(
      true
    )
  })

  it('starts flat and emits upward side streaks during the entrance', () => {
    const { ctx, linearStops } = context()
    drawTrackedPlayerRing(
      ctx,
      {
        center: [0.5, 0.8],
        ring: uncalibratedRing(14),
        color: '#ef4444',
        style: 'rise-shadow',
        entranceProgress: 0.4,
      },
      dctx
    )

    expect(ctx.createLinearGradient).toHaveBeenCalledTimes(2)
    expect(ctx.lineTo).toHaveBeenCalledTimes(2)
    expect(linearStops).toContainEqual([1, 'rgba(239, 68, 68, 0)'])
  })

  it('draws a forced-white core and seven coloured radar rim segments', () => {
    const { ctx, linearStops } = context()
    drawTrackedPlayerRing(
      ctx,
      {
        center: [0.5, 0.8],
        ring: uncalibratedRing(14),
        color: '#3b82f6',
        style: 'radar-orbit',
        motionMs: 900,
      },
      dctx
    )

    expect(ctx.fill).toHaveBeenCalledOnce()
    expect(ctx.stroke).toHaveBeenCalledTimes(7)
    expect(
      linearStops.every(([, color]) => color.includes('255, 255, 255'))
    ).toBe(true)
    expect(ctx.strokeStyle).toBe('rgba(59, 130, 246, 0.98)')
  })
})
