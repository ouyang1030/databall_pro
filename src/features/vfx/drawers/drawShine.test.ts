import { describe, expect, it, vi } from 'vitest'

import {
  SHINE_PERIOD_MS,
  drawShineTrail,
  shineBeadCount,
  shineEndpointFade,
  shineMarkerRadius,
  shinePhase,
  shineTrailSamples,
} from './drawShine'

describe('shine animation', () => {
  it('travels from tail to head over one period', () => {
    expect(shinePhase(0)).toBe(0)
    expect(shinePhase(SHINE_PERIOD_MS / 2)).toBeCloseTo(0.5)
    expect(shinePhase(SHINE_PERIOD_MS - 1)).toBeGreaterThan(0.99)
  })

  it('accelerates from slow to fast and decelerates back to slow', () => {
    const step = SHINE_PERIOD_MS * 0.1
    const startDistance = shinePhase(step) - shinePhase(0)
    const middleDistance =
      shinePhase(SHINE_PERIOD_MS * 0.6) - shinePhase(SHINE_PERIOD_MS * 0.5)
    const endDistance =
      shinePhase(SHINE_PERIOD_MS - 1) - shinePhase(SHINE_PERIOD_MS * 0.9)

    expect(middleDistance).toBeGreaterThan(startDistance * 4)
    expect(middleDistance).toBeGreaterThan(endDistance * 4)
  })

  it('supports a smaller marker without changing the default size', () => {
    const normal = shineMarkerRadius(5, { shape: 'circle', color: '#fff' })
    const compact = shineMarkerRadius(5, {
      shape: 'circle',
      color: '#fff',
      scale: 0.52,
    })

    expect(normal).toBe(3)
    expect(compact).toBeCloseTo(1.56)
  })

  it('builds an ordered fading trail behind the leading point', () => {
    const samples = shineTrailSamples(0.5)
    expect(samples.length).toBeGreaterThan(2)
    expect(samples[0]?.t).toBeLessThan(samples.at(-1)?.t ?? 0)
    expect(samples[0]?.intensity).toBeLessThan(samples.at(-1)?.intensity ?? 0)
    expect(samples.at(-1)?.t).toBeCloseTo(0.5)
  })

  it('fades away at the loop endpoints', () => {
    expect(shineTrailSamples(0).every(sample => sample.intensity === 0)).toBe(
      true
    )
    expect(shineTrailSamples(1).every(sample => sample.intensity === 0)).toBe(
      true
    )
    expect(shineEndpointFade(0)).toBe(0)
    expect(shineEndpointFade(0.5)).toBe(1)
    expect(shineEndpointFade(1)).toBe(0)
  })

  it('adds beads on a long path so the tail stays one streak', () => {
    const along = (length: number) => (t: number) => [t * length, 0] as const
    const radius = 3
    expect(shineBeadCount(along(150), 0.5, radius)).toBe(9)
    for (const length of [400, 700, 1000]) {
      const beads = shineBeadCount(along(length), 0.5, radius)
      const gap = (length * 0.1) / (beads - 1)
      expect(gap).toBeLessThan(radius * 2)
    }
  })

  it.each([1, 2, 4])(
    'bounds every bead without cutting off its glow at %i pixels per unit',
    dpr => {
      const dims = { width: 960, height: 540, dpr }
      const boxes: number[][] = []
      const beads: { x: number; y: number; reach: number }[] = []
      const ctx = {
        shadowBlur: 0,
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        fill: vi.fn(),
        rect: (...box: number[]) => boxes.push(box),
        clip: vi.fn(),
        arc(x: number, y: number, radius: number) {
          // A canvas shadow, in backing-store pixels, ends at 1.5 times its blur.
          beads.push({
            x,
            y,
            reach: radius + (1.5 * this.shadowBlur) / dpr,
          })
        },
      }
      drawShineTrail(
        ctx as unknown as CanvasRenderingContext2D,
        t => [100 + 300 * t, 200],
        0.5,
        { shape: 'circle', color: '#fff' },
        6,
        dims
      )

      expect(ctx.clip).toHaveBeenCalledTimes(boxes.length)
      // Each bead is a glowing circle and a smaller bright one.
      expect(beads).toHaveLength(boxes.length * 2)
      beads.forEach(({ x, y, reach }, index) => {
        const [left = 0, top = 0, width = 0, height = 0] =
          boxes[Math.floor(index / 2)] ?? []
        expect(x - reach).toBeGreaterThan(left)
        expect(y - reach).toBeGreaterThan(top)
        expect(x + reach).toBeLessThan(left + width)
        expect(y + reach).toBeLessThan(top + height)
      })
    }
  )
})
