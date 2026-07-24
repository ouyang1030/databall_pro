import { describe, expect, it } from 'vitest'

import {
  avoidDistanceLabelOverlap,
  closedDistanceSegments,
  consecutiveDistanceSegments,
  placePolygonDistanceLabel,
} from './drawSegmentDistanceLabels'

describe('consecutiveDistanceSegments', () => {
  it('returns N−1 visible connectors without closing the polygon', () => {
    expect(
      consecutiveDistanceSegments([
        { center: [0.1, 0.2], opacity: 1 },
        { center: [0.5, 0.3], opacity: 0.6 },
        { center: [0.7, 0.8], opacity: 0.9 },
      ])
    ).toEqual([
      { a: [0.1, 0.2], b: [0.5, 0.3], opacity: 0.6 },
      { a: [0.5, 0.3], b: [0.7, 0.8], opacity: 0.6 },
    ])
  })
})

describe('closedDistanceSegments', () => {
  it('returns all N polygon edges including the closing edge', () => {
    expect(
      closedDistanceSegments([
        [0.1, 0.2],
        [0.7, 0.2],
        [0.4, 0.8],
      ])
    ).toEqual([
      { a: [0.1, 0.2], b: [0.7, 0.2] },
      { a: [0.7, 0.2], b: [0.4, 0.8] },
      { a: [0.4, 0.8], b: [0.1, 0.2] },
    ])
  })

  it('points every label normal away from the polygon interior', () => {
    const segments = closedDistanceSegments(
      [
        [0.1, 0.1],
        [0.9, 0.1],
        [0.9, 0.8],
        [0.1, 0.8],
      ],
      { width: 1000, height: 500, dpr: 1 }
    )

    expect(segments.map(segment => segment.labelNormal)).toEqual([
      [0, -1],
      [1, -0],
      [0, 1],
      [-1, -0],
    ])
  })
})

describe('avoidDistanceLabelOverlap', () => {
  it('keeps a separated midpoint unchanged', () => {
    expect(avoidDistanceLabelOverlap([300, 200], [[100, 100]])).toEqual([
      300, 200,
    ])
  })

  it('stacks nearby labels upward deterministically', () => {
    expect(avoidDistanceLabelOverlap([200, 180], [[210, 175]])).toEqual([
      200, 141,
    ])
    expect(
      avoidDistanceLabelOverlap(
        [200, 180],
        [
          [210, 175],
          [205, 150],
        ]
      )
    ).toEqual([200, 116])
  })
})

describe('placePolygonDistanceLabel', () => {
  it('uses actual pill bounds and first shifts a collision along the edge', () => {
    expect(
      placePolygonDistanceLabel(
        [200, 180],
        [0, 1],
        { width: 640, height: 360, dpr: 1 },
        { width: 60, height: 20 },
        [{ x: 210, y: 170, width: 60, height: 20 }]
      )
    ).toEqual([176, 180])
  })

  it('caps outward collision movement at 16 pixels', () => {
    const anchor = placePolygonDistanceLabel(
      [200, 180],
      [0, 1],
      { width: 640, height: 360, dpr: 1 },
      { width: 60, height: 20 },
      [{ x: 140, y: 160, width: 100, height: 35 }]
    )

    expect(anchor[1]).toBe(196)
    expect(Math.abs(anchor[0] - 200)).toBeLessThanOrEqual(24)
  })
})
