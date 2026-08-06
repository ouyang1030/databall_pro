import { describe, expect, it } from 'vitest'

import type { VfxEffect } from '../types'
import {
  createVfxExportModelSnapshot,
  hasMagnifierEffect,
} from './exportSnapshot'

describe('createVfxExportModelSnapshot', () => {
  it('detaches nested effect and hold data from later editor mutations', () => {
    const points: [number, number][] = [
      [0.1, 0.2],
      [0.3, 0.4],
      [0.5, 0.6],
    ]
    const effects: VfxEffect[] = [
      {
        id: 'zone',
        kind: 'zone',
        points,
        color: '#fff',
        stroke: '#fff',
        strokeWidth: 2,
      },
    ]
    const holds = [{ id: 'h', sourceMs: 0, holdDurationMs: 3000 }]
    const snapshot = createVfxExportModelSnapshot(effects, holds)

    points[0] = [0.9, 0.9]
    holds[0]!.holdDurationMs = 9000

    const zone = snapshot.effects[0]
    expect(zone?.kind === 'zone' ? zone.points[0] : null).toEqual([0.1, 0.2])
    expect(snapshot.holds[0]?.holdDurationMs).toBe(3000)
  })

  it('detects an export that contains a magnifier', () => {
    const snapshot = createVfxExportModelSnapshot(
      [
        {
          id: 'm',
          kind: 'magnifier',
          center: [0.5, 0.5],
          radius: 0.1,
          zoom: 2,
          border: '#fff',
        },
      ],
      []
    )

    expect(hasMagnifierEffect(snapshot)).toBe(true)
  })
})
