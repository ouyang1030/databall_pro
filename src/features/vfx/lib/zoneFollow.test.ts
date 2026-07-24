import { describe, expect, it } from 'vitest'

import { zoneFollowVertices } from './zoneFollow'
import type { Detection, ZoneEffect } from '../types'

const effect: ZoneEffect = {
  id: 'zone',
  kind: 'zone',
  points: [
    [0.2, 0.3],
    [0.6, 0.3],
    [0.5, 0.7],
  ],
  color: '#f00',
  stroke: '#f00',
  strokeWidth: 2,
}

const detections: Detection[] = [
  {
    cls: 'player',
    conf: 0.9,
    bbox: [0.1, 0.1, 0.2, 0.3],
    trackId: 4,
  },
  {
    cls: 'player',
    conf: 0.9,
    bbox: [0.4, 0.2, 0.2, 0.5],
    trackId: 8,
  },
]

describe('zoneFollowVertices', () => {
  it('binds every hit vertex and snaps it to bbox bottom-centre feet', () => {
    const result = zoneFollowVertices(effect, detections, true)
    expect(result.points).toEqual([
      [0.2, 0.4],
      [0.5, 0.7],
      [0.5, 0.7],
    ])
    expect(result.pointTrackIds).toEqual([4, 8, 8])
  })

  it('snapshots each independently tracked vertex when follow is disabled', () => {
    const result = zoneFollowVertices(
      { ...effect, pointTrackIds: [4, null, 8] },
      [],
      false,
      trackId =>
        trackId === 4
          ? { feet: [0.25, 0.45], opacity: 1 }
          : { feet: [0.75, 0.8], opacity: 1 }
    )
    expect(result.points).toEqual([
      [0.25, 0.45],
      [0.6, 0.3],
      [0.75, 0.8],
    ])
    expect(result.pointTrackIds).toEqual([null, null, null])
  })
})
