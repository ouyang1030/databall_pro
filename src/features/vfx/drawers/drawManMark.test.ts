import { describe, expect, it, vi } from 'vitest'

import type { FieldCalibration } from '@/lib/bindings'
import type { Detection } from '../types'
import { drawManMark, resolveManMarkPlayer } from './drawManMark'

const detection: Detection = {
  cls: 'player',
  trackId: 7,
  bbox: [0.4, 0.3, 0.08, 0.2],
  conf: 0.9,
}

function drawingContext(): CanvasRenderingContext2D {
  const linearGradient = {
    addColorStop: vi.fn(),
  }
  return {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    arc: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    createRadialGradient: vi.fn(() => ({
      addColorStop: vi.fn(),
    })),
    createLinearGradient: vi.fn(() => linearGradient),
    globalAlpha: 1,
    lineJoin: '',
    lineCap: '',
    lineWidth: 1,
    strokeStyle: '',
    fillStyle: '',
    shadowColor: '',
    shadowBlur: 0,
    globalCompositeOperation: 'source-over',
  } as unknown as CanvasRenderingContext2D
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
    const ctx = drawingContext()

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
        ringStyle: 'rise-shadow',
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

  it('flows the default Shine from the first-picked blue role toward the red role', () => {
    const ctx = drawingContext()
    drawManMark(
      ctx,
      {
        id: 'static-mark',
        kind: 'manMark',
        defenderTrackId: 2,
        attackerTrackId: 8,
        tracking: false,
        defenderCenter: [0.2, 0.8],
        attackerCenter: [0.6, 0.8],
        ringStyle: 'rise-shadow',
      },
      {
        dims: { width: 200, height: 100, dpr: 1 },
        currentMs: 0,
        animationMs: 700,
        video: null,
        source: null,
        calibration: null,
        detections: [],
      }
    )

    // 700 ms is one quarter of the 2.8 s cycle. Cubic ease maps it to
    // t=0.0625, so the leading Shine remains near the blue/defender end.
    const shineArcs = vi.mocked(ctx.arc).mock.calls
    expect(shineArcs.length).toBeGreaterThan(0)
    expect(shineArcs.at(-1)?.[0]).toBeCloseTo(45)
    expect(shineArcs.at(-1)?.[1]).toBeCloseTo(80)
  })

  it('colours the connector from blue defender to red attacker', () => {
    const ctx = drawingContext()
    drawManMark(
      ctx,
      {
        id: 'static-mark',
        kind: 'manMark',
        defenderTrackId: 2,
        attackerTrackId: 8,
        tracking: false,
        defenderCenter: [0.2, 0.8],
        attackerCenter: [0.6, 0.8],
        ringStyle: 'rise-shadow',
      },
      {
        dims: { width: 200, height: 100, dpr: 1 },
        currentMs: 0,
        animationMs: 700,
        video: null,
        source: null,
        calibration: null,
        detections: [],
      }
    )

    expect(ctx.createLinearGradient).toHaveBeenCalledWith(40, 80, 120, 80)
    const gradient = vi.mocked(ctx.createLinearGradient).mock.results[0]?.value
    expect(gradient?.addColorStop).toHaveBeenNthCalledWith(1, 0, '#3b82f6')
    expect(gradient?.addColorStop).toHaveBeenNthCalledWith(2, 1, '#f87171')
  })

  it('keeps the rings the same size when the detected box changes', () => {
    const ringWidths = (boxWidth: number) => {
      const ctx = drawingContext()
      const player = (trackId: number, x: number): Detection => ({
        ...detection,
        trackId,
        bbox: [x - boxWidth / 2, 0.3, boxWidth, 0.2],
      })
      drawManMark(
        ctx,
        {
          id: 'mark',
          kind: 'manMark',
          defenderTrackId: 2,
          attackerTrackId: 8,
          tracking: true,
          ringStyle: 'rise-shadow',
        },
        {
          dims: { width: 960, height: 540, dpr: 1 },
          currentMs: 5000,
          video: null,
          source: { width: 1050, height: 680 },
          // 10 px of the picture per metre.
          calibration: {
            homography: [0.1, 0, 0, 0, 0.1, 0, 0, 0, 1],
            inverseHomography: [10, 0, 0, 0, 10, 0, 0, 0, 1],
          } as unknown as FieldCalibration,
          detections: [player(2, 0.3), player(8, 0.6)],
        }
      )
      return vi.mocked(ctx.ellipse).mock.calls.map(call => call[2])
    }
    const narrow = ringWidths(0.02)
    expect(narrow.length).toBeGreaterThan(0)
    expect(ringWidths(0.05)).toEqual(narrow)
  })

  it('replays the static pair rings while paused without hiding the connector', () => {
    const effect = {
      id: 'static-mark',
      kind: 'manMark',
      defenderTrackId: 2,
      attackerTrackId: 8,
      tracking: false,
      defenderCenter: [0.2, 0.8],
      attackerCenter: [0.6, 0.75],
      ringStyle: 'rise-shadow',
      startMs: 1000,
    } as const
    const baseContext = {
      dims: { width: 200, height: 100, dpr: 1 },
      currentMs: 1000,
      video: {
        paused: true,
        videoWidth: 0,
        videoHeight: 0,
      } as HTMLVideoElement,
      source: null,
      calibration: null,
      detections: [],
      revealElapsedMs: 0,
    }

    const start = drawingContext()
    drawManMark(start, effect, baseContext)
    expect(start.stroke).toHaveBeenCalledTimes(1)
    expect(start.ellipse).not.toHaveBeenCalled()

    const midway = drawingContext()
    drawManMark(midway, effect, { ...baseContext, revealElapsedMs: 450 })
    expect(midway.ellipse).toHaveBeenCalled()
  })
})
