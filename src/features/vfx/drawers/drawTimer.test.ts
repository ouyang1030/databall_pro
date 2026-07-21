import { describe, expect, it, vi } from 'vitest'

import type { TimerEffect } from '../types'
import { drawTimer, measureTimerEffectBbox } from './drawTimer'

function drawingContext() {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    measureText: vi.fn(() => ({ width: 96 })),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    font: '',
    textBaseline: 'alphabetic',
    textAlign: 'start',
    fillStyle: '',
    globalAlpha: 1,
  } as unknown as CanvasRenderingContext2D
}

const effect: TimerEffect = {
  id: 'timer',
  kind: 'timer',
  pos: [0.25, 0.4],
  color: '#fff',
  fontSize: 28,
  segments: [{ startMs: 1_000 }],
}

const dims = { width: 800, height: 450, dpr: 1 }

describe('drawTimer', () => {
  it('draws the source-time value and a measured backing box', () => {
    const ctx = drawingContext()
    drawTimer(ctx, effect, {
      dims,
      currentMs: 63_349,
      video: null,
      source: null,
      calibration: null,
      detections: [],
    })

    expect(ctx.fillText).toHaveBeenCalledWith('62:34', 200, 180)
    expect(ctx.fillRect).toHaveBeenCalledWith(192, 161, 112, 38)
  })

  it('measures from the left-middle position anchor', () => {
    const ctx = drawingContext()
    expect(measureTimerEffectBbox(ctx, effect, dims, 1_000)).toEqual({
      x: 192,
      y: 161,
      w: 112,
      h: 38,
    })
  })
})
