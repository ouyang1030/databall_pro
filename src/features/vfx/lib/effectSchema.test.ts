import { describe, expect, it } from 'vitest'

import { parseEffect } from './effectSchema'
import type { VfxEffect } from '../types'

/** Round-trip a typed effect: stringify → JSON.parse → parseEffect. */
function rt(effect: VfxEffect): VfxEffect | null {
  return parseEffect(JSON.parse(JSON.stringify(effect)))
}

describe('parseEffect — round-trip every kind', () => {
  it('arrow with all optional fields', () => {
    const e: VfxEffect = {
      id: 'a',
      kind: 'arrow',
      start: [0.1, 0.2],
      end: [0.8, 0.9],
      color: '#facc15',
      width: 3,
      style: 'dashed',
      startMs: 100,
      endMs: 5000,
      keyframes: [
        { tMs: 0, start: [0, 0], end: [1, 1] },
        { tMs: 500, start: [0.5, 0.5], end: [1, 1] },
      ],
    }
    expect(rt(e)).toEqual(e)
  })

  it('text', () => {
    const e: VfxEffect = {
      id: 't',
      kind: 'text',
      pos: [0.5, 0.5],
      text: 'press',
      color: '#fff',
      fontSize: 18,
    }
    expect(rt(e)).toEqual(e)
  })

  it('zone', () => {
    const e: VfxEffect = {
      id: 'z',
      kind: 'zone',
      points: [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
      fill: 'rgba(255,0,0,0.25)',
      stroke: '#f00',
      strokeWidth: 2,
    }
    expect(rt(e)).toEqual(e)
  })

  it('line', () => {
    const e: VfxEffect = {
      id: 'l',
      kind: 'line',
      start: [0, 0],
      end: [1, 1],
      color: '#fff',
      width: 2,
      style: 'solid',
    }
    expect(rt(e)).toEqual(e)
  })

  it('distanceLine (optional color)', () => {
    const e: VfxEffect = {
      id: 'd',
      kind: 'distanceLine',
      a: [0.1, 0.1],
      b: [0.9, 0.9],
    }
    expect(rt(e)).toEqual(e)
  })

  it('magnifier', () => {
    const e: VfxEffect = {
      id: 'm',
      kind: 'magnifier',
      center: [0.5, 0.5],
      radius: 0.12,
      zoom: 2,
      border: '#fff',
    }
    expect(rt(e)).toEqual(e)
  })

  it('arrow3d', () => {
    const e: VfxEffect = {
      id: 'a3d',
      kind: 'arrow3d',
      start: [0.1, 0.5],
      end: [0.9, 0.5],
      color: '#facc15',
      shaftWidthM: 0.6,
    }
    expect(rt(e)).toEqual(e)
  })
})

describe('parseEffect — rejection cases', () => {
  it('null', () => {
    expect(parseEffect(null)).toBeNull()
  })

  it('non-object (number, string, array)', () => {
    expect(parseEffect(7)).toBeNull()
    expect(parseEffect('arrow')).toBeNull()
    expect(parseEffect([])).toBeNull()
  })

  it('missing id', () => {
    expect(
      parseEffect({
        kind: 'arrow',
        start: [0, 0],
        end: [1, 1],
        color: '#fff',
        width: 3,
      })
    ).toBeNull()
  })

  it('empty-string id', () => {
    expect(
      parseEffect({
        id: '',
        kind: 'arrow',
        start: [0, 0],
        end: [1, 1],
        color: '#fff',
        width: 3,
      })
    ).toBeNull()
  })

  it('unknown kind', () => {
    expect(parseEffect({ id: 'x', kind: 'rainbow', color: '#fff' })).toBeNull()
  })

  it('arrow with missing required field', () => {
    expect(
      parseEffect({ id: 'a', kind: 'arrow', start: [0, 0] /* no end */ })
    ).toBeNull()
  })

  it('arrow with non-finite coord', () => {
    expect(
      parseEffect({
        id: 'a',
        kind: 'arrow',
        start: [Number.NaN, 0],
        end: [1, 1],
        color: '#fff',
        width: 3,
      })
    ).toBeNull()
  })

  it('arrow with non-string color', () => {
    expect(
      parseEffect({
        id: 'a',
        kind: 'arrow',
        start: [0, 0],
        end: [1, 1],
        color: 123,
        width: 3,
      })
    ).toBeNull()
  })

  it('arrow with unknown style value', () => {
    expect(
      parseEffect({
        id: 'a',
        kind: 'arrow',
        start: [0, 0],
        end: [1, 1],
        color: '#fff',
        width: 3,
        style: 'squiggly',
      })
    ).toBeNull()
  })

  it('arrow with malformed keyframe', () => {
    expect(
      parseEffect({
        id: 'a',
        kind: 'arrow',
        start: [0, 0],
        end: [1, 1],
        color: '#fff',
        width: 3,
        keyframes: [{ tMs: 'not a number', start: [0, 0], end: [1, 1] }],
      })
    ).toBeNull()
  })

  it('zone with empty points array', () => {
    expect(
      parseEffect({
        id: 'z',
        kind: 'zone',
        points: [],
        fill: '#fff',
        stroke: '#fff',
        strokeWidth: 2,
      })
    ).toBeNull()
  })

  it('magnifier with non-finite zoom', () => {
    expect(
      parseEffect({
        id: 'm',
        kind: 'magnifier',
        center: [0.5, 0.5],
        radius: 0.1,
        zoom: Infinity,
        border: '#fff',
      })
    ).toBeNull()
  })

  it('Vec2Norm with wrong arity', () => {
    expect(
      parseEffect({
        id: 'l',
        kind: 'line',
        start: [0, 0, 0],
        end: [1, 1],
        color: '#fff',
        width: 2,
      })
    ).toBeNull()
  })

  it('distanceLine missing both endpoints', () => {
    expect(parseEffect({ id: 'd', kind: 'distanceLine' })).toBeNull()
  })

  it('text with non-string text body', () => {
    expect(
      parseEffect({
        id: 't',
        kind: 'text',
        pos: [0, 0],
        text: 42,
        color: '#fff',
        fontSize: 12,
      })
    ).toBeNull()
  })
})

describe('parseEffect — preserved optional fields', () => {
  it('keeps undefined startMs / endMs out of the result', () => {
    const e = parseEffect({
      id: 'l',
      kind: 'line',
      start: [0, 0],
      end: [1, 1],
      color: '#fff',
      width: 2,
    })
    expect(e).not.toBeNull()
    expect((e as { startMs?: number }).startMs).toBeUndefined()
  })

  it('accepts startMs without endMs', () => {
    const e = parseEffect({
      id: 'l',
      kind: 'line',
      start: [0, 0],
      end: [1, 1],
      color: '#fff',
      width: 2,
      startMs: 500,
    })
    expect(e).not.toBeNull()
    expect((e as { startMs?: number }).startMs).toBe(500)
  })

  it('rejects non-numeric startMs', () => {
    expect(
      parseEffect({
        id: 'l',
        kind: 'line',
        start: [0, 0],
        end: [1, 1],
        color: '#fff',
        width: 2,
        startMs: 'soon',
      })
    ).toBeNull()
  })
})
