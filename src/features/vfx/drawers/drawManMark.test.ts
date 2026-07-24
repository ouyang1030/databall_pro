import { describe, expect, it, vi } from 'vitest'

import type { Detection } from '../types'
import { drawManMark, resolveManMarkPlayer } from './drawManMark'

const detection: Detection = {
  cls: 'player',
  trackId: 7,
  bbox: [0.4, 0.3, 0.08, 0.2],
  conf: 0.9,
}

describe('resolveManMarkPlayer', () => {
  it('prefers the exact-time interpolated feet and grace opacity', () => {
    expect(
      resolveManMarkPlayer([detection], 7, () => ({
        feet: [0.52, 0.7],
        opacity: 0.4,
      }))
    ).toEqual({ feet: [0.52, 0.7], opacity: 0.4, bboxWNorm: 0.08 })
  })

  it('treats a missing exact-time anchor as unavailable', () => {
    expect(resolveManMarkPlayer([detection], 7, () => null)).toBeNull()
  })

  it('uses current detections only when no interpolator is supplied', () => {
    expect(resolveManMarkPlayer([detection], 7)).toEqual({
      feet: [0.44, 0.5],
      opacity: 1,
      bboxWNorm: 0.08,
    })
  })

  it('draws a static pair from saved feet without live detections', () => {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      ellipse: vi.fn(),
      fill: vi.fn(),
      globalAlpha: 1,
      lineJoin: '',
      lineCap: '',
      lineWidth: 1,
      strokeStyle: '',
      fillStyle: '',
    } as unknown as CanvasRenderingContext2D

    drawManMark(
      ctx,
      {
        id: 'static-mark',
        kind: 'manMark',
        defenderTrackId: 2,
        attackerTrackId: 8,
        tracking: false,
        defenderCenter: [0.2, 0.8],
        attackerCenter: [0.6, 0.75],
      },
      {
        dims: { width: 200, height: 100, dpr: 1 },
        currentMs: 0,
        video: null,
        source: null,
        calibration: null,
        detections: [],
        trackAnchorAt: vi.fn(() => null),
      }
    )

    expect(ctx.moveTo).toHaveBeenCalledWith(40, 80)
    expect(ctx.lineTo).toHaveBeenCalledWith(120, 75)
  })
})
