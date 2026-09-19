import { describe, expect, it } from 'vitest'

import {
  KEYFRAME_SNAP_MS,
  interpolateArrowAt,
  upsertArrowKeyframe,
} from './interpolation'
import type { ArrowEffect, ArrowKeyframe } from '../types'

function makeArrow(keyframes?: readonly ArrowKeyframe[]): ArrowEffect {
  return {
    id: 'a',
    kind: 'arrow',
    start: [0.1, 0.5],
    end: [0.9, 0.5],
    color: '#fff',
    width: 3,
    keyframes,
  }
}

describe('interpolateArrowAt', () => {
  it('returns static start/end when no keyframes', () => {
    const { start, end } = interpolateArrowAt(makeArrow(), 1234)
    expect(start).toEqual([0.1, 0.5])
    expect(end).toEqual([0.9, 0.5])
  })

  it('returns static start/end when keyframes is empty array', () => {
    const { start, end } = interpolateArrowAt(makeArrow([]), 1234)
    expect(start).toEqual([0.1, 0.5])
    expect(end).toEqual([0.9, 0.5])
  })

  it('uses the single keyframe at all times when only one exists', () => {
    const kf: ArrowKeyframe = {
      tMs: 500,
      start: [0.2, 0.3],
      end: [0.4, 0.5],
    }
    const { start, end } = interpolateArrowAt(makeArrow([kf]), 1000)
    expect(start).toEqual([0.2, 0.3])
    expect(end).toEqual([0.4, 0.5])
  })

  it('clamps to the first keyframe before its time', () => {
    const arrow = makeArrow([
      { tMs: 100, start: [0, 0], end: [1, 1] },
      { tMs: 200, start: [0.5, 0.5], end: [1, 1] },
    ])
    const { start } = interpolateArrowAt(arrow, 50)
    expect(start).toEqual([0, 0])
  })

  it('clamps to the last keyframe after its time', () => {
    const arrow = makeArrow([
      { tMs: 100, start: [0, 0], end: [1, 1] },
      { tMs: 200, start: [0.5, 0.5], end: [1, 1] },
    ])
    const { start } = interpolateArrowAt(arrow, 9999)
    expect(start).toEqual([0.5, 0.5])
  })

  it('linearly interpolates between two surrounding keyframes', () => {
    const arrow = makeArrow([
      { tMs: 0, start: [0, 0], end: [0, 1] },
      { tMs: 1000, start: [1, 0], end: [1, 1] },
    ])
    // Midpoint in time → midpoint in position.
    const mid = interpolateArrowAt(arrow, 500)
    expect(mid.start).toEqual([0.5, 0])
    expect(mid.end).toEqual([0.5, 1])
  })

  it('interpolates within the correct surrounding pair for multi-keyframe arrows', () => {
    const arrow = makeArrow([
      { tMs: 0, start: [0, 0], end: [1, 1] },
      { tMs: 100, start: [0.5, 0.5], end: [1, 1] },
      { tMs: 200, start: [1, 1], end: [1, 1] },
    ])
    // 75% between kf[1] (100ms) and kf[2] (200ms).
    const at175 = interpolateArrowAt(arrow, 175)
    expect(at175.start[0]).toBeCloseTo(0.5 + (1 - 0.5) * 0.75)
    expect(at175.start[1]).toBeCloseTo(0.5 + (1 - 0.5) * 0.75)
  })
})

describe('upsertArrowKeyframe', () => {
  it('appends and sorts when no existing keyframes', () => {
    const list = upsertArrowKeyframe(undefined, {
      tMs: 100,
      start: [0, 0],
      end: [1, 1],
    })
    expect(list).toHaveLength(1)
    expect(list[0]!.tMs).toBe(100)
  })

  it('appends in time order when new sample is later', () => {
    const list = upsertArrowKeyframe(
      [{ tMs: 100, start: [0, 0], end: [1, 1] }],
      { tMs: 500, start: [0.5, 0.5], end: [1, 1] }
    )
    expect(list.map(k => k.tMs)).toEqual([100, 500])
  })

  it('sorts when new sample lands between existing ones', () => {
    const list = upsertArrowKeyframe(
      [
        { tMs: 100, start: [0, 0], end: [1, 1] },
        { tMs: 500, start: [1, 1], end: [1, 1] },
      ],
      { tMs: 300, start: [0.5, 0.5], end: [1, 1] }
    )
    expect(list.map(k => k.tMs)).toEqual([100, 300, 500])
  })

  it(`replaces (does not duplicate) a keyframe within ${KEYFRAME_SNAP_MS}ms of an existing one`, () => {
    const list = upsertArrowKeyframe(
      [{ tMs: 1000, start: [0, 0], end: [1, 1] }],
      { tMs: 1000 + KEYFRAME_SNAP_MS - 1, start: [0.9, 0.9], end: [1, 1] }
    )
    expect(list).toHaveLength(1)
    expect(list[0]!.start).toEqual([0.9, 0.9])
  })

  it(`keeps both when samples are ≥ ${KEYFRAME_SNAP_MS}ms apart`, () => {
    const list = upsertArrowKeyframe(
      [{ tMs: 1000, start: [0, 0], end: [1, 1] }],
      { tMs: 1000 + KEYFRAME_SNAP_MS, start: [0.9, 0.9], end: [1, 1] }
    )
    expect(list).toHaveLength(2)
  })

  it('does not mutate the input keyframes array', () => {
    const original = [
      { tMs: 100, start: [0, 0] as const, end: [1, 1] as const },
    ]
    const snapshot = [...original]
    upsertArrowKeyframe(original, {
      tMs: 200,
      start: [0.5, 0.5],
      end: [1, 1],
    })
    expect(original).toEqual(snapshot)
  })
})

describe('upsertArrowKeyframe never produces two samples at one time', () => {
  const at = (tMs: number) => ({
    tMs,
    start: [0.1, 0.1] as [number, number],
    end: [0.5, 0.5] as [number, number],
  })

  it('replaces the nearest sample in range, not the first', () => {
    // [0, 60] → edit at 30 replaces 0 → [30, 60] → edit at 60 used to
    // replace 30 (first in range) and leave [60, 60].
    let list = upsertArrowKeyframe([at(0), at(60)], at(30))
    list = upsertArrowKeyframe(list, at(60))
    expect(list.map(kf => kf.tMs)).toEqual([30, 60])
  })

  it('drops an exact duplicate left by older data', () => {
    const list = upsertArrowKeyframe([at(60), at(60)], at(200))
    expect(list.map(kf => kf.tMs)).toEqual([60, 200])
  })
})
