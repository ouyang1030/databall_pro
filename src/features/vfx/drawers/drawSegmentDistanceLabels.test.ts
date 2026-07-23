import { describe, expect, it } from 'vitest'

import {
  avoidDistanceLabelOverlap,
  consecutiveDistanceSegments,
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
