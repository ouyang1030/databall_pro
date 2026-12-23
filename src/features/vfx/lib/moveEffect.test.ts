import { describe, expect, it } from 'vitest'

import {
  clampTranslation,
  effectBoundsPx,
  isMovableEffect,
  translateEffect,
} from './moveEffect'
import { parseEffect } from './effectSchema'
import type {
  ArrowEffect,
  FreeFormEffect,
  MovePlayerEffect,
  TimerEffect,
  Vec2Norm,
  VfxEffect,
} from '../types'

const closeTo = (a: Vec2Norm | undefined, b: Vec2Norm) => {
  expect(a?.[0]).toBeCloseTo(b[0])
  expect(a?.[1]).toBeCloseTo(b[1])
}

const arrow = (over: Partial<ArrowEffect> = {}): ArrowEffect => ({
  id: 'a',
  kind: 'arrow',
  start: [0.2, 0.2],
  end: [0.6, 0.4],
  color: '#fff',
  width: 3,
  ...over,
})

const movePlayer: MovePlayerEffect = {
  id: 'move',
  kind: 'movePlayer',
  source: [0.2, 0.8],
  target: [0.6, 0.7],
  cutoutDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
  cutoutSize: [0.1, 0.2],
  cutoutAnchor: [0.5, 1],
  arrowColor: '#ef4444',
  arrowWidth: 5,
}

describe('translateEffect', () => {
  it('shifts arrow start/end/mid and keyframes', () => {
    const e = arrow({
      mid: [0.4, 0.3],
      keyframes: [{ tMs: 0, start: [0.1, 0.1], end: [0.8, 0.8] }],
    })
    const m = translateEffect(e, 0.1, -0.05) as ArrowEffect
    closeTo(m.start, [0.3, 0.15])
    closeTo(m.end, [0.7, 0.35])
    closeTo(m.mid, [0.5, 0.25])
    closeTo(m.keyframes?.[0]?.start, [0.2, 0.05])
  })

  it('drops grass-lock (pointsField) when moving a zone', () => {
    const zone = {
      id: 'z',
      kind: 'zone',
      points: [
        [0.1, 0.1],
        [0.3, 0.1],
        [0.2, 0.3],
      ],
      pointsField: [
        [0, 0],
        [1, 0],
        [0.5, 1],
      ],
      pointTrackIds: [3, null, 9],
      trackId: 3,
      color: '#fff',
      stroke: '#fff',
      strokeWidth: 2,
    } as unknown as VfxEffect
    const m = translateEffect(zone, 0.05, 0.05)
    expect(m.kind).toBe('zone')
    if (m.kind === 'zone') {
      closeTo(m.points[0], [0.15, 0.15])
      expect(m.pointsField).toBeUndefined()
      expect(m.pointTrackIds).toBeUndefined()
      expect(m.trackId).toBeUndefined()
    }
  })

  it('shifts every point of a free-form stroke', () => {
    const stroke: FreeFormEffect = {
      id: 'ff',
      kind: 'freeForm',
      points: [
        [0.1, 0.2],
        [0.3, 0.4],
      ],
      color: '#fff',
      width: 3,
    }
    const moved = translateEffect(stroke, 0.1, -0.05) as FreeFormEffect
    closeTo(moved.points[0], [0.2, 0.15])
    closeTo(moved.points[1], [0.4, 0.35])
  })

  it('moves a timer without changing its recorded intervals', () => {
    const value: TimerEffect = {
      id: 'timer',
      kind: 'timer',
      pos: [0.2, 0.3],
      color: '#fff',
      fontSize: 28,
      segments: [{ startMs: 1_000, endMs: 2_000 }],
    }
    const moved = translateEffect(value, 0.1, -0.05) as TimerEffect
    closeTo(moved.pos, [0.3, 0.25])
    expect(moved.segments).toEqual(value.segments)
  })

  it('moves both endpoints of move-player while retaining its capture', () => {
    const moved = translateEffect(movePlayer, 0.1, -0.05) as MovePlayerEffect
    closeTo(moved.source, [0.3, 0.75])
    closeTo(moved.target, [0.7, 0.65])
    expect(moved.cutoutDataUrl).toBe(movePlayer.cutoutDataUrl)
  })

  it('leaves man-mark unchanged (binds tracks, no free geometry)', () => {
    const mm = {
      id: 'm',
      kind: 'manMark',
      defenderTrackId: 1,
      attackerTrackId: 2,
    } as unknown as VfxEffect
    expect(translateEffect(mm, 0.1, 0.1)).toBe(mm)
  })

  it('leaves a player plate with its player', () => {
    const plate = { id: 'p', kind: 'playerPlate' } as VfxEffect
    expect(translateEffect(plate, 0.1, 0.1)).toBe(plate)
    expect(isMovableEffect(plate)).toBe(false)
  })
})

describe('isMovableEffect', () => {
  it('rejects man-mark and track-bound effects', () => {
    expect(isMovableEffect(arrow())).toBe(true)
    expect(isMovableEffect(arrow({ trackId: 7 }))).toBe(false)
    const mm = { kind: 'manMark' } as unknown as VfxEffect
    expect(isMovableEffect(mm)).toBe(false)
    const zone = {
      id: 'z',
      kind: 'zone',
      points: [
        [0.1, 0.1],
        [0.3, 0.1],
        [0.2, 0.3],
      ],
      pointTrackIds: [3, null, 9],
      color: '#fff',
      stroke: '#fff',
      strokeWidth: 2,
    } as VfxEffect
    expect(isMovableEffect(zone)).toBe(false)
  })
})

describe('effectBoundsPx', () => {
  const dims = { width: 100, height: 100, dpr: 1 }

  it('bounds a two-point effect from its endpoints', () => {
    const b = effectBoundsPx(arrow(), dims)
    expect(b).toEqual({ minX: 20, minY: 20, maxX: 60, maxY: 40 })
  })

  it('extends the box to a supplied lob apex', () => {
    const lob = {
      id: 'l',
      kind: 'arc3d',
      start: [0.2, 0.5],
      end: [0.6, 0.5],
      color: '#fff',
      arcHeightM: 5,
      shaftWidthM: 0.5,
    } as unknown as VfxEffect
    const b = effectBoundsPx(lob, dims, undefined, [40, 10])
    expect(b?.minY).toBe(10) // apex lifts the top of the box
  })

  it('bounds all samples of a free-form stroke', () => {
    const stroke: FreeFormEffect = {
      id: 'ff',
      kind: 'freeForm',
      points: [
        [0.1, 0.7],
        [0.5, 0.2],
        [0.8, 0.6],
      ],
      color: '#fff',
      width: 3,
    }
    expect(effectBoundsPx(stroke, dims)).toEqual({
      minX: 10,
      minY: 20,
      maxX: 80,
      maxY: 70,
    })
  })

  it('uses the measured bbox for a timer', () => {
    const value: TimerEffect = {
      id: 'timer',
      kind: 'timer',
      pos: [0.2, 0.3],
      color: '#fff',
      fontSize: 28,
      segments: [],
    }
    expect(effectBoundsPx(value, dims, { x: 15, y: 20, w: 80, h: 38 })).toEqual(
      { minX: 15, minY: 20, maxX: 95, maxY: 58 }
    )
  })

  it('uses the measured bbox for a player plate', () => {
    const plate = { id: 'p', kind: 'playerPlate' } as VfxEffect
    expect(effectBoundsPx(plate, dims, { x: 15, y: 20, w: 80, h: 24 })).toEqual(
      { minX: 15, minY: 20, maxX: 95, maxY: 44 }
    )
    expect(effectBoundsPx(plate, dims)).toBeNull()
  })

  it('bounds the source, arrow and target player crop', () => {
    const bounds = effectBoundsPx(movePlayer, dims)
    expect(bounds?.minX).toBeCloseTo(20)
    expect(bounds?.minY).toBeCloseTo(50)
    expect(bounds?.maxX).toBeCloseTo(65)
    expect(bounds?.maxY).toBeCloseTo(80)
  })

  it('bounds a static Man Marking snapshot but not a live-only legacy pair', () => {
    const mm = { kind: 'manMark' } as unknown as VfxEffect
    expect(effectBoundsPx(mm, dims)).toBeNull()
    expect(
      effectBoundsPx(
        {
          id: 'static-mark',
          kind: 'manMark',
          defenderTrackId: 2,
          attackerTrackId: 8,
          tracking: false,
          defenderCenter: [0.2, 0.8],
          attackerCenter: [0.6, 0.75],
          ringStyle: 'rise-shadow',
        },
        dims
      )
    ).toEqual({ minX: 20, minY: 75, maxX: 60, maxY: 80 })
  })
})

describe('dragging stays inside the frame', () => {
  it('stops a drag at the edge instead of pushing points past it', () => {
    // start.x = 0.2, end.x = 0.6: 0.4 of room to the right, 0.2 to the left.
    expect(clampTranslation(arrow(), 0.9, 0)).toEqual([0.4, 0])
    expect(clampTranslation(arrow(), -0.9, 0)).toEqual([-0.2, 0])
    expect(clampTranslation(arrow(), 0, 0.9)).toEqual([0, 0.6])
  })

  it('counts keyframes and the curve control point as part of the effect', () => {
    const curved = arrow({ mid: [0.9, 0.3] })
    expect(clampTranslation(curved, 0.5, 0)[0]).toBeCloseTo(0.1)
  })

  it('lets an effect saved off-frame come back in but not go further out', () => {
    const offFrame = arrow({ end: [1.1, 0.4] })
    expect(clampTranslation(offFrame, 0.2, 0)).toEqual([0, 0])
    expect(clampTranslation(offFrame, -0.1, 0)).toEqual([-0.1, 0])
  })

  it('never produces an effect its own schema would reject', () => {
    const zone: VfxEffect = {
      id: 'z',
      kind: 'zone',
      points: [
        [0.2, 0.2],
        [0.5, 0.2],
        [0.35, 0.5],
      ],
      color: '#22c55e',
      stroke: '#22c55e',
      strokeWidth: 2,
    } as VfxEffect
    expect(parseEffect(zone)).not.toBeNull()
    const moved = translateEffect(zone, -0.9, 0.9)
    expect(parseEffect(moved)).not.toBeNull()
  })

  it('returns the same object when the clamp leaves nothing to move', () => {
    const atEdge = arrow({ start: [0.4, 0.2], end: [1, 0.4] })
    expect(translateEffect(atEdge, 0.3, 0)).toBe(atEdge)
  })
})
