import { describe, expect, it, vi } from 'vitest'

import {
  clockwiseZoneEdges,
  clockwiseZonePerimeter,
  resolveZoneVertices,
  strokeZone,
  zoneStripeRects,
} from './drawZone'
import type { ZoneEffect } from '../types'
import { revealPolygonFromCenter } from './reveal'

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

describe('Zone fill styles', () => {
  const points = [
    [0.1, 0.2],
    [0.9, 0.2],
    [0.5, 0.8],
  ] as const

  it('builds alternating coloured bands with transparent gaps', () => {
    expect(zoneStripeRects(points, dims)).toEqual([
      { x: 10, y: 10, width: 2, height: 30 },
      { x: 24, y: 10, width: 12, height: 30 },
      { x: 48, y: 10, width: 12, height: 30 },
      { x: 72, y: 10, width: 12, height: 30 },
    ])
  })

  it('clips striped fill rectangles while the legacy default remains solid', () => {
    const makeContext = () =>
      ({
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        clip: vi.fn(),
        fill: vi.fn(),
        fillRect: vi.fn(),
        stroke: vi.fn(),
      }) as unknown as CanvasRenderingContext2D

    const striped = makeContext()
    strokeZone(
      striped,
      {
        points,
        fill: 'rgba(255,0,0,0.4)',
        fillStyle: 'striped',
        stroke: '#fff',
        strokeWidth: 2,
      },
      dims
    )
    expect(striped.clip).toHaveBeenCalledOnce()
    expect(striped.fill).not.toHaveBeenCalled()
    expect(striped.fillRect).toHaveBeenCalledTimes(4)

    const solid = makeContext()
    strokeZone(
      solid,
      {
        points,
        fill: 'rgba(255,0,0,0.4)',
        stroke: '#fff',
        strokeWidth: 2,
      },
      dims
    )
    expect(solid.fill).toHaveBeenCalledOnce()
    expect(solid.clip).not.toHaveBeenCalled()
  })

  it('can collapse only the fill while retaining the completed border', () => {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      clip: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
    } as unknown as CanvasRenderingContext2D

    strokeZone(
      ctx,
      {
        points,
        fillPoints: revealPolygonFromCenter(points, 0),
        fill: 'rgba(255,0,0,0.4)',
        stroke: '#fff',
        strokeWidth: 2,
      },
      dims
    )

    // Outline (clip), collapsed fill, then the complete border.
    expect(ctx.clip).toHaveBeenCalledOnce()
    expect(vi.mocked(ctx.moveTo).mock.calls[0]).toEqual([10, 10])
    expect(vi.mocked(ctx.moveTo).mock.calls[1]?.[0]).toBeCloseTo(50)
    expect(vi.mocked(ctx.moveTo).mock.calls[1]?.[1]).toBeCloseTo(20)
    expect(vi.mocked(ctx.moveTo).mock.calls[2]).toEqual([10, 10])
    expect(vi.mocked(ctx.lineTo).mock.calls.slice(-2)).toEqual([
      [90, 10],
      [50, 40],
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
