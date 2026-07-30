import { describe, expect, it, vi } from 'vitest'

import type { VfxEffect } from '../types'
import {
  boundTrackIds,
  drawTrackLockIndicators,
  TRACK_LOCK_DOT_RADIUS_PX,
} from './drawTrackLockIndicator'

const zone: VfxEffect = {
  id: 'zone',
  kind: 'zone',
  pointTrackIds: [7, null, null],
  points: [
    [0.1, 0.1],
    [0.2, 0.1],
    [0.15, 0.2],
  ],
  color: '#000',
  stroke: '#fff',
  strokeWidth: 2,
}

describe('player-follow lock indicators', () => {
  it('collects single, chain and Man Marking track ids without duplicates', () => {
    expect(boundTrackIds(zone)).toEqual([7])
    expect(
      boundTrackIds({
        ...zone,
        pointTrackIds: [3, null, 3],
      })
    ).toEqual([3])
    expect(
      boundTrackIds({
        id: 'chain',
        kind: 'linkedRings',
        nodes: [
          { center: [0.1, 0.1], trackId: 3 },
          { center: [0.2, 0.2], trackId: 3 },
          { center: [0.3, 0.3], trackId: 9 },
        ],
        color: '#fff',
        radiusM: 1.5,
        ringStyle: 'rise-shadow',
      })
    ).toEqual([3, 9])
    expect(
      boundTrackIds({
        id: 'mark',
        kind: 'manMark',
        defenderTrackId: 2,
        attackerTrackId: 8,
        ringStyle: 'rise-shadow',
      })
    ).toEqual([2, 8])
    expect(
      boundTrackIds({
        id: 'static-mark',
        kind: 'manMark',
        defenderTrackId: 2,
        attackerTrackId: 8,
        tracking: false,
        defenderCenter: [0.2, 0.8],
        attackerCenter: [0.6, 0.75],
        ringStyle: 'rise-shadow',
      })
    ).toEqual([])
  })

  it('draws at the exact-time feet and obeys resolver opacity', () => {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      globalAlpha: 1,
      shadowColor: '',
      shadowBlur: 0,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
    } as unknown as CanvasRenderingContext2D

    drawTrackLockIndicators(ctx, zone, {
      dims: { width: 200, height: 100, dpr: 1 },
      currentMs: 0,
      video: null,
      source: null,
      calibration: null,
      detections: [],
      trackAnchorAt: () => ({ feet: [0.25, 0.8], opacity: 0.4 }),
    })

    expect(ctx.arc).toHaveBeenCalledWith(
      50,
      80,
      TRACK_LOCK_DOT_RADIUS_PX,
      0,
      Math.PI * 2
    )
  })

  it('does not fall back to a stale sampled bbox after exact-time loss', () => {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      globalAlpha: 1,
    } as unknown as CanvasRenderingContext2D

    drawTrackLockIndicators(ctx, zone, {
      dims: { width: 200, height: 100, dpr: 1 },
      currentMs: 0,
      video: null,
      source: null,
      calibration: null,
      detections: [
        {
          cls: 'player',
          trackId: 7,
          bbox: [0.2, 0.2, 0.1, 0.5],
          conf: 0.9,
        },
      ],
      trackAnchorAt: () => null,
    })

    expect(ctx.arc).not.toHaveBeenCalled()
  })
})
