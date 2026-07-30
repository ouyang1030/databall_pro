import { describe, expect, it, vi } from 'vitest'

import { drawSpotlightTrail } from './drawSpotlightTrail'

describe('drawSpotlightTrail', () => {
  it('draws one tapered fading stroke per adjacent point', () => {
    const strokeStyles: string[] = []
    const lineWidths: number[] = []
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      lineCap: '',
      lineJoin: '',
      set strokeStyle(value: string) {
        strokeStyles.push(value)
      },
      set lineWidth(value: number) {
        lineWidths.push(value)
      },
    } as unknown as CanvasRenderingContext2D

    drawSpotlightTrail(ctx, [
      [
        { x: 10, y: 20, progress: 0 },
        { x: 20, y: 20, progress: 0.5 },
        { x: 30, y: 20, progress: 1 },
      ],
    ])

    expect(ctx.stroke).toHaveBeenCalledTimes(2)
    expect(strokeStyles).toEqual([
      'rgba(39, 39, 42, 0.36)',
      'rgba(39, 39, 42, 0.72)',
    ])
    expect(lineWidths[1]).toBeGreaterThan(lineWidths[0] ?? 0)
  })

  it('does not bridge separate track segments', () => {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      lineCap: '',
      lineJoin: '',
      strokeStyle: '',
      lineWidth: 1,
    } as unknown as CanvasRenderingContext2D

    drawSpotlightTrail(ctx, [
      [
        { x: 0, y: 0, progress: 0 },
        { x: 1, y: 1, progress: 0.25 },
      ],
      [
        { x: 3, y: 3, progress: 0.75 },
        { x: 4, y: 4, progress: 1 },
      ],
    ])

    expect(ctx.stroke).toHaveBeenCalledTimes(2)
  })
})
