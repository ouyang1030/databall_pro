import { describe, expect, it } from 'vitest'

import {
  detectionFeet,
  fieldPositionDistance,
  projectPlayersToField,
} from './fieldPosition'
import type { Detection } from '../types'
import type { FieldCalibration } from '@/lib/bindings'

/** A FieldCalibration whose pixel→field homography is a pure scale `s`
 *  (field = s · pixel). Only `homography` is read by the helper. */
const scaleCalib = (s: number) =>
  ({ homography: [s, 0, 0, 0, s, 0, 0, 0, 1] }) as unknown as FieldCalibration

const player = (
  trackId: number | undefined,
  bbox: [number, number, number, number],
  cls: Detection['cls'] = 'player'
): Detection => ({ trackId, cls, bbox, conf: 0.9 })

describe('detectionFeet', () => {
  it('is the bbox bottom-centre, not the centre', () => {
    // bbox x=0.2 y=0.3 w=0.1 h=0.4 → feet = (0.25, 0.7)
    expect(detectionFeet(player(1, [0.2, 0.3, 0.1, 0.4]))).toEqual([0.25, 0.7])
  })
})

describe('projectPlayersToField', () => {
  const source = { width: 1000, height: 1000 }

  it('projects each player feet to metres keyed by trackId', () => {
    // 1px = 0.1m. Player feet at (0.25, 0.7) norm → (250, 700)px → (25, 70)m.
    const map = projectPlayersToField(
      [player(7, [0.2, 0.3, 0.1, 0.4])],
      scaleCalib(0.1),
      source
    )
    const pos = map.get(7)
    expect(pos?.[0]).toBeCloseTo(25, 6)
    expect(pos?.[1]).toBeCloseTo(70, 6)
  })

  it('skips untracked detections and non-player classes', () => {
    const map = projectPlayersToField(
      [
        player(undefined, [0, 0, 0.1, 0.1]), // no trackId
        player(3, [0, 0, 0.1, 0.1], 'referee'), // wrong class
        player(4, [0, 0, 0.1, 0.1], 'goalkeeper'), // kept
      ],
      scaleCalib(1),
      source
    )
    expect(map.has(4)).toBe(true)
    expect(map.size).toBe(1)
  })

  it('returns an empty map without calibration or valid source', () => {
    const det = [player(1, [0, 0, 0.1, 0.1])]
    expect(projectPlayersToField(det, null, source).size).toBe(0)
    expect(projectPlayersToField(det, scaleCalib(1), null).size).toBe(0)
    expect(
      projectPlayersToField(det, scaleCalib(1), { width: 0, height: 0 }).size
    ).toBe(0)
  })
})

describe('fieldPositionDistance', () => {
  it('measures on the field plane (3-4-5)', () => {
    expect(fieldPositionDistance([0, 0], [3, 4])).toBeCloseTo(5, 6)
  })
})
