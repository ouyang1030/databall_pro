import { describe, expect, it } from 'vitest'

import {
  DYNAMIC_METRIC_LABEL_SCALE,
  DISTANCE_LABEL_SHINE_PERIOD_MS,
  distanceLabelFontPx,
  distanceLabelLayout,
  distanceLabelShinePhase,
} from './drawDistanceLabel'

const dims = { width: 640, height: 360, dpr: 1 }

describe('distanceLabelShinePhase', () => {
  it('moves linearly left-to-right and loops deterministically', () => {
    expect(distanceLabelShinePhase(0)).toBe(0)
    expect(distanceLabelShinePhase(DISTANCE_LABEL_SHINE_PERIOD_MS / 2)).toBe(
      0.5
    )
    expect(distanceLabelShinePhase(DISTANCE_LABEL_SHINE_PERIOD_MS)).toBe(0)
  })
})

describe('distanceLabelLayout', () => {
  it('centres above a normal path midpoint', () => {
    const layout = distanceLabelLayout([320, 180], dims, 50, 16)
    expect(layout.x + layout.width / 2).toBeCloseTo(320)
    expect(layout.y + layout.height).toBeLessThan(180)
  })

  it('clamps the rounded pill inside every frame edge', () => {
    const topLeft = distanceLabelLayout([0, 0], dims, 80, 16)
    const bottomRight = distanceLabelLayout([640, 360], dims, 80, 16)
    expect(topLeft.x).toBeGreaterThanOrEqual(4)
    expect(topLeft.y).toBeGreaterThanOrEqual(4)
    expect(bottomRight.x + bottomRight.width).toBeLessThanOrEqual(636)
    expect(bottomRight.y + bottomRight.height).toBeLessThanOrEqual(356)
  })

  it('can centre an area pill on an interior anchor', () => {
    const layout = distanceLabelLayout([320, 180], dims, 60, 16, 'center')
    expect(layout.x + layout.width / 2).toBeCloseTo(320)
    expect(layout.y + layout.height / 2).toBeCloseTo(180)
  })
})

describe('distanceLabelFontPx', () => {
  it('keeps static labels at their existing size and compacts dynamic labels', () => {
    expect(distanceLabelFontPx(dims)).toBe(12)
    expect(distanceLabelFontPx(dims, DYNAMIC_METRIC_LABEL_SCALE)).toBe(10)
    expect(
      distanceLabelFontPx(
        { width: 1920, height: 1080, dpr: 1 },
        DYNAMIC_METRIC_LABEL_SCALE
      )
    ).toBe(20)
  })
})
