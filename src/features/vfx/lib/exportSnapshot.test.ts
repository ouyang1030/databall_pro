import { describe, expect, it } from 'vitest'

import type { Detection, VfxEffect } from '../types'
import { createVfxExportModelSnapshot, pictureUse } from './exportSnapshot'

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
})

describe('pictureUse', () => {
  const effect = (kind: VfxEffect['kind']) => ({ kind }) as VfxEffect
  const player: Detection = { cls: 'player', conf: 1, bbox: [0, 0, 0.1, 0.1] }

  it('needs the exact picture for a magnifier, tracked or not', () => {
    expect(pictureUse([effect('zone'), effect('magnifier')], [])).toBe('copied')
  })

  it('needs outlines where players stand in front of the drawing', () => {
    expect(pictureUse([effect('zone')], [player])).toBe('outlined')
    expect(pictureUse([effect('terrainLine')], [player])).toBe('outlined')
  })

  it('needs no picture without players or without a drawing on the pitch', () => {
    expect(pictureUse([effect('zone')], [])).toBeNull()
    expect(pictureUse([effect('text')], [player])).toBeNull()
    expect(pictureUse([], [player])).toBeNull()
  })
})
