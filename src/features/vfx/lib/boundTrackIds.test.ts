import { describe, expect, it } from 'vitest'

import { boundTrackIds } from './boundTrackIds'
import type { VfxEffect } from '../types'

describe('boundTrackIds', () => {
  it('collects the ids an effect follows beyond its base trackId', () => {
    const chain = {
      id: 'c',
      kind: 'linkedRings',
      nodes: [
        { center: [0.1, 0.1], trackId: 4 },
        { center: [0.2, 0.2] },
        { center: [0.3, 0.3], trackId: 9 },
      ],
    } as unknown as VfxEffect
    const zone = {
      id: 'z',
      kind: 'zone',
      points: [],
      pointTrackIds: [null, 2, 3],
    } as unknown as VfxEffect
    expect(boundTrackIds(chain)).toEqual([4, 9])
    expect(boundTrackIds(zone)).toEqual([2, 3])
  })

  it('counts a Man Marking pair only while it follows the players', () => {
    const live = {
      id: 'm',
      kind: 'manMark',
      defenderTrackId: 1,
      attackerTrackId: 2,
    } as unknown as VfxEffect
    const snapshot = { ...live, tracking: false } as VfxEffect
    expect(boundTrackIds(live)).toEqual([1, 2])
    expect(boundTrackIds(snapshot)).toEqual([])
  })

  it('returns the base trackId of a follow effect', () => {
    const halo = {
      id: 'h',
      kind: 'spotlight',
      center: [0.5, 0.5],
      trackId: 7,
    } as unknown as VfxEffect
    expect(boundTrackIds(halo)).toEqual([7])
  })
})
