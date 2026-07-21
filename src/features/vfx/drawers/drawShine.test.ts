import { describe, expect, it } from 'vitest'

import { SHINE_PERIOD_MS, shinePhase, shineTrailSamples } from './drawShine'

describe('shine animation', () => {
  it('travels from tail to head over one period', () => {
    expect(shinePhase(0)).toBe(0)
    expect(shinePhase(SHINE_PERIOD_MS / 2)).toBeCloseTo(0.5)
    expect(shinePhase(SHINE_PERIOD_MS - 1)).toBeGreaterThan(0.99)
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
  })
})
