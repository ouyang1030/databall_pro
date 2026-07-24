import { describe, expect, it } from 'vitest'

import {
  clockwiseZoneEdges,
  clockwiseZonePerimeter,
  resolveZoneVertices,
} from './drawZone'
import type { ZoneEffect } from '../types'

const dims = { width: 100, height: 50, dpr: 1 }

describe('Zone clockwise shine geometry', () => {
  it('normalizes counter-clockwise input without changing the polygon shape', () => {
    expect(
      clockwiseZonePerimeter(
        [
          [0, 0],
          [0, 1],
          [1, 1],
          [1, 0],
        ],
        dims
      )
    ).toEqual([
      [0, 0],
      [100, 0],
      [100, 50],
      [0, 50],
    ])
  })

  it('creates one simultaneous clockwise Shine path per vertex', () => {
    const edges = clockwiseZoneEdges(
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ],
      dims
    )
    expect(edges).toEqual([
      [
        [0, 0],
        [100, 0],
      ],
      [
        [100, 0],
        [100, 50],
      ],
      [
        [100, 50],
        [0, 50],
      ],
      [
        [0, 50],
        [0, 0],
      ],
    ])
  })
})

describe('Zone per-vertex tracking', () => {
  const effect: ZoneEffect = {
    id: 'zone',
    kind: 'zone',
    points: [
      [0.1, 0.2],
      [0.4, 0.2],
      [0.3, 0.6],
    ],
    pointTrackIds: [3, null, 9],
    color: '#f00',
    stroke: '#f00',
    strokeWidth: 2,
  }

  it('resolves each bound vertex from its own exact-time track', () => {
    const result = resolveZoneVertices(effect, {
      dims,
      currentMs: 0,
      video: null,
      source: null,
      calibration: null,
      detections: [],
      trackAnchorAt: trackId =>
        trackId === 3
          ? { feet: [0.2, 0.7], opacity: 1 }
          : { feet: [0.8, 0.9], opacity: 0.6 },
    })
    expect(result.points).toEqual([
      [0.2, 0.7],
      [0.4, 0.2],
      [0.8, 0.9],
    ])
    expect(result.opacity).toBe(0.6)
  })

  it('hides the closed area when any bound vertex is unavailable', () => {
    const result = resolveZoneVertices(effect, {
      dims,
      currentMs: 0,
      video: null,
      source: null,
      calibration: null,
      detections: [],
      trackAnchorAt: trackId =>
        trackId === 3 ? { feet: [0.2, 0.7], opacity: 1 } : null,
    })
    expect(result.opacity).toBe(0)
  })
})
