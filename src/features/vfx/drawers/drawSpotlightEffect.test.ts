import { describe, expect, it, vi } from 'vitest'

import type { SpotlightEffect } from '../types'
import { drawSpotlightEffect } from './drawSpotlightEffect'
import type { DrawContext } from './types'

function context(): CanvasRenderingContext2D {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    createRadialGradient: vi.fn(() => ({
      addColorStop: vi.fn(),
    })),
    createLinearGradient: vi.fn(() => ({
      addColorStop: vi.fn(),
    })),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: '',
    shadowColor: '',
    shadowBlur: 0,
  } as unknown as CanvasRenderingContext2D
}

function drawContext(trackTrailAt: DrawContext['trackTrailAt']): DrawContext {
  return {
    dims: { width: 200, height: 100, dpr: 1 },
    currentMs: 3000,
    video: null,
    source: null,
    calibration: null,
    detections: [],
    trackTrailAt,
  }
}

const effect: SpotlightEffect = {
  id: 'spot',
  kind: 'spotlight',
  center: [0.5, 0.8],
  variant: 'ring',
  color: '#facc15',
  radiusM: 1.5,
  ringStyle: 'rise-shadow',
  trail: { durationMs: 3000 },
}

describe('drawSpotlightEffect trail', () => {
  it('does not invent a trail for a static Spotlight', () => {
    const trackTrailAt = vi.fn(() => [])
    drawSpotlightEffect(context(), effect, drawContext(trackTrailAt))
    expect(trackTrailAt).not.toHaveBeenCalled()
  })

  it('requests the configured past window for a followed Spotlight', () => {
    const trackTrailAt = vi.fn(() => [])
    drawSpotlightEffect(
      context(),
      { ...effect, trackId: 7 },
      drawContext(trackTrailAt)
    )
    expect(trackTrailAt).toHaveBeenCalledWith(7, 3000)
  })

  it('does not reach before the effect follow start', () => {
    const trackTrailAt = vi.fn(() => [])
    drawSpotlightEffect(
      context(),
      { ...effect, trackId: 7, startMs: 2500 },
      drawContext(trackTrailAt)
    )
    expect(trackTrailAt).toHaveBeenCalledWith(7, 500)
  })
})

describe('drawSpotlightEffect beam entrance', () => {
  it('keeps a static Spotlight beam fully drawn', () => {
    const ctx = context()
    drawSpotlightEffect(
      ctx,
      { ...effect, variant: 'beam' },
      drawContext(undefined)
    )

    // As wide at the ground as the ring: 1.5 m, 4.5 px on this small canvas.
    expect(ctx.lineTo).toHaveBeenCalledWith(104.5, 80)
    expect(ctx.lineTo).toHaveBeenCalledWith(95.5, 80)
  })

  it('starts a static Spotlight beam when playback reaches its source start', () => {
    const ctx = context()
    drawSpotlightEffect(
      ctx,
      { ...effect, variant: 'beam', startMs: 3000 },
      drawContext(undefined)
    )

    expect(ctx.lineTo).not.toHaveBeenCalled()
    expect(ctx.fill).not.toHaveBeenCalled()
  })

  it('continues a static Spotlight entrance while the video is paused', () => {
    const ctx = context()
    drawSpotlightEffect(
      ctx,
      { ...effect, variant: 'beam', startMs: 3000 },
      {
        ...drawContext(undefined),
        video: {
          paused: true,
          videoWidth: 0,
          videoHeight: 0,
        } as HTMLVideoElement,
        revealElapsedMs: 450,
      }
    )

    expect(ctx.lineTo).toHaveBeenCalled()
    expect(ctx.fill).toHaveBeenCalled()
  })

  it('starts a followed Spotlight beam at its overhead apex', () => {
    const ctx = context()
    drawSpotlightEffect(
      ctx,
      {
        ...effect,
        variant: 'beam',
        trackId: 7,
        startMs: 3000,
      },
      drawContext(undefined)
    )

    expect(ctx.lineTo).not.toHaveBeenCalled()
    expect(ctx.fill).not.toHaveBeenCalled()
  })
})
