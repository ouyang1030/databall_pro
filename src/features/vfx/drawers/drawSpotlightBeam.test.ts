import { describe, expect, it, vi } from 'vitest'

import { drawSpotlightBeam, spotlightBeamGeometry } from './drawSpotlightBeam'

const DIMS = { width: 960, height: 540, dpr: 1 }

function context() {
  const linearStops: [number, string][] = []
  const radialStops: [number, string][] = []
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(),
    createLinearGradient: vi.fn(() => ({
      addColorStop: (offset: number, color: string) =>
        linearStops.push([offset, color]),
    })),
    createRadialGradient: vi.fn(() => ({
      addColorStop: (offset: number, color: string) =>
        radialStops.push([offset, color]),
    })),
    fillStyle: '',
    shadowColor: '',
    shadowBlur: 0,
  } as unknown as CanvasRenderingContext2D
  return { ctx, linearStops, radialStops }
}

describe('Spotlight beam entrance', () => {
  it('starts empty and eases from the apex toward the player', () => {
    expect(spotlightBeamGeometry(80, 14, 50, 0)).toBeNull()
    expect(spotlightBeamGeometry(80, 14, 50, 0.5)).toEqual({
      apexY: 30,
      frontY: 73.75,
      halfWidth: 12.25,
      progress: 0.875,
    })
  })

  it('draws a selected-colour partial beam with a soft moving front', () => {
    const { ctx, linearStops, radialStops } = context()
    drawSpotlightBeam(
      ctx,
      {
        cx: 100,
        cy: 80,
        rx: 14,
        beamHeight: 50,
        color: '#3b82f6',
        entranceProgress: 0.5,
      },
      DIMS
    )

    expect(ctx.lineTo).toHaveBeenNthCalledWith(1, 112.25, 73.75)
    expect(ctx.lineTo).toHaveBeenNthCalledWith(2, 87.75, 73.75)
    expect(ctx.fill).toHaveBeenCalledTimes(2)
    expect(
      linearStops.some(([, color]) => color.includes('59, 130, 246'))
    ).toBe(true)
    expect(radialStops).toContainEqual([1, 'rgba(59, 130, 246, 0)'])
  })

  it('settles into the complete original beam without a moving front', () => {
    const { ctx, linearStops } = context()
    drawSpotlightBeam(
      ctx,
      {
        cx: 100,
        cy: 80,
        rx: 14,
        beamHeight: 50,
        color: '#ef4444',
        entranceProgress: 1,
      },
      DIMS
    )

    expect(ctx.lineTo).toHaveBeenNthCalledWith(1, 114, 80)
    expect(ctx.lineTo).toHaveBeenNthCalledWith(2, 86, 80)
    expect(ctx.fill).toHaveBeenCalledOnce()
    expect(ctx.createRadialGradient).not.toHaveBeenCalled()
    expect(linearStops).toContainEqual([1, 'rgba(239, 68, 68, 0.22)'])
  })

  it('reaches the settled brightness gradually', () => {
    /** Opacity at the foot of the beam. */
    const baseAlpha = (entranceProgress: number) => {
      const { ctx, linearStops } = context()
      drawSpotlightBeam(
        ctx,
        {
          cx: 100,
          cy: 80,
          rx: 14,
          beamHeight: 50,
          color: '#ef4444',
          entranceProgress,
        },
        DIMS
      )
      const color = linearStops.find(([offset]) => offset === 1)?.[1] ?? ''
      return Number(/([\d.]+)\)$/.exec(color)?.[1])
    }
    let previous = baseAlpha(0.5)
    for (let progress = 0.52; progress <= 1; progress += 0.02) {
      const alpha = baseAlpha(progress)
      expect(Math.abs(alpha - previous)).toBeLessThan(0.02)
      previous = alpha
    }
  })
})
