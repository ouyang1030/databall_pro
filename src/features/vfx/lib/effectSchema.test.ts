import { describe, expect, it } from 'vitest'

import {
  parseEffect,
  parseEffectPayload,
  parseHoldsPayload,
  serializeEffectPayload,
  serializeHoldsPayload,
} from './effectSchema'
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

  it('free-form static stroke', () => {
    const e: VfxEffect = {
      id: 'ff',
      kind: 'freeForm',
      points: [
        [0.1, 0.2],
        [0.2, 0.25],
        [0.4, 0.3],
      ],
      color: '#facc15',
      width: 3,
    }
    expect(rt(e)).toEqual(e)
  })

  it('free-form rejects player tracking to remain purely static', () => {
    expect(
      parseEffect({
        id: 'ff',
        kind: 'freeForm',
        points: [
          [0.1, 0.2],
          [0.4, 0.3],
        ],
        color: '#facc15',
        width: 3,
        trackId: 7,
      })
    ).toBeNull()
  })

  it('timer with paused and running source-time segments', () => {
    const e: VfxEffect = {
      id: 'timer',
      kind: 'timer',
      pos: [0.4, 0.2],
      color: '#fff',
      fontSize: 28,
      segments: [{ startMs: 1_000, endMs: 3_000 }, { startMs: 5_000 }],
    }
    expect(rt(e)).toEqual(e)
  })

  it('timer rejects player tracking and malformed intervals', () => {
    const base = {
      id: 'timer',
      kind: 'timer',
      pos: [0.4, 0.2],
      color: '#fff',
      fontSize: 28,
    }
    expect(parseEffect({ ...base, segments: [], trackId: 7 })).toBeNull()
    expect(
      parseEffect({
        ...base,
        segments: [
          { startMs: 5_000, endMs: 6_000 },
          { startMs: 5_500, endMs: 7_000 },
        ],
      })
    ).toBeNull()
    expect(
      parseEffect({
        ...base,
        segments: [{ startMs: 1_000 }, { startMs: 2_000 }],
      })
    ).toBeNull()
  })

  it('player plate, with and without a name and number', () => {
    const e: VfxEffect = {
      id: 'plate',
      kind: 'playerPlate',
      startMs: 4_000,
      teamId: 'home-id',
      playerId: 'p9',
      number: '9',
      name: 'Mia van Dijk',
      color: '#ef4444',
      showSpeed: true,
    }
    const bare: VfxEffect = { ...e, number: null, name: null }
    for (const plate of [e, bare]) {
      expect(
        parseEffectPayload(JSON.parse(serializeEffectPayload(plate)))
      ).toEqual(plate)
    }

    expect(parseEffect({ ...e, trackId: 7 })).toBeNull()
    expect(parseEffect({ ...e, playerId: '' })).toBeNull()
    expect(parseEffect({ ...e, teamId: undefined })).toBeNull()
    expect(parseEffect({ ...e, number: 9 })).toBeNull()
    expect(parseEffect({ ...e, showSpeed: 'yes' })).toBeNull()
  })

  it('move-player static PNG capture', () => {
    const e: VfxEffect = {
      id: 'move',
      kind: 'movePlayer',
      source: [0.2, 0.8],
      target: [0.6, 0.7],
      cutoutDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
      cutoutSize: [0.05, 0.16],
      cutoutAnchor: [0.5, 0.97],
      arrowColor: '#ef4444',
      arrowWidth: 5,
    }
    expect(rt(e)).toEqual(e)
  })

  it('move-player rejects tracking and unsafe/non-PNG captures', () => {
    const base = {
      id: 'move',
      kind: 'movePlayer',
      source: [0.2, 0.8],
      target: [0.6, 0.7],
      cutoutDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
      cutoutSize: [0.05, 0.16],
      cutoutAnchor: [0.5, 0.97],
      arrowColor: '#ef4444',
      arrowWidth: 5,
    }
    expect(parseEffect({ ...base, trackId: 25 })).toBeNull()
    expect(
      parseEffect({ ...base, cutoutDataUrl: 'https://example.com/player.png' })
    ).toBeNull()
    expect(
      parseEffect({ ...base, cutoutDataUrl: 'data:image/svg+xml;base64,AA==' })
    ).toBeNull()
    expect(parseEffect({ ...base, cutoutSize: [0, 0.16] })).toBeNull()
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
      pointTrackIds: [3, null, 9],
      color: '#ff0000',
      fillStyle: 'striped',
      stroke: '#f00',
      strokeWidth: 2,
      shineColor: '#fff',
      showDistance: true,
      showArea: true,
    }
    expect(rt(e)).toEqual(e)
  })

  it('rejects an unknown Zone fill style', () => {
    expect(
      parseEffect({
        id: 'z',
        kind: 'zone',
        points: [
          [0, 0],
          [1, 0],
          [1, 1],
        ],
        color: '#ff0000',
        fillStyle: 'checkerboard',
        stroke: '#f00',
        strokeWidth: 2,
      })
    ).toBeNull()
  })

  it('rejects the removed persisted Zone RGBA fill shape', () => {
    expect(
      parseEffect({
        id: 'z-old-fill',
        kind: 'zone',
        points: [
          [0, 0],
          [1, 0],
          [1, 1],
        ],
        color: '#ff0000',
        fill: 'rgba(255,0,0,0.25)',
        stroke: '#f00',
        strokeWidth: 2,
      })
    ).toBeNull()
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

  it('arc3d', () => {
    const e: VfxEffect = {
      id: 'arc',
      kind: 'arc3d',
      start: [0.1, 0.8],
      end: [0.7, 0.4],
      color: '#facc15',
      arcHeightM: 5,
      shaftWidthM: 0.5,
    }
    expect(rt(e)).toEqual(e)
  })

  it('manMark', () => {
    const e: VfxEffect = {
      id: 'mm',
      kind: 'manMark',
      defenderTrackId: 4,
      attackerTrackId: 9,
      ringStyle: 'radar-orbit',
      showDistance: true,
    }
    expect(rt(e)).toEqual(e)
  })

  it('static manMark snapshot', () => {
    const e: VfxEffect = {
      id: 'mm-static',
      kind: 'manMark',
      defenderTrackId: 4,
      attackerTrackId: 9,
      tracking: false,
      defenderCenter: [0.2, 0.8],
      attackerCenter: [0.6, 0.75],
      ringStyle: 'radar-orbit',
    }
    expect(rt(e)).toEqual(e)
  })

  it('spotlight bound to a player', () => {
    const e: VfxEffect = {
      id: 'sp',
      kind: 'spotlight',
      center: [0.4, 0.8],
      trackId: 7,
      variant: 'beam',
      color: '#22d3ee',
      radiusM: 1.5,
      ringStyle: 'radar-orbit',
      trail: {
        durationMs: 3000,
      },
    }
    expect(rt(e)).toEqual(e)
  })

  it('spotlight rejects an unknown variant', () => {
    expect(
      parseEffect({
        id: 'sp',
        kind: 'spotlight',
        center: [0.4, 0.8],
        variant: 'strobe',
        color: '#fff',
        radiusM: 1.5,
      })
    ).toBeNull()
  })

  it('spotlight rejects an invalid trail window', () => {
    expect(
      parseEffect({
        id: 'sp',
        kind: 'spotlight',
        center: [0.4, 0.8],
        variant: 'ring',
        color: '#fff',
        radiusM: 1.5,
        trail: { durationMs: 0 },
      })
    ).toBeNull()
  })

  it('spotlight rejects an unknown tracked-ring style', () => {
    expect(
      parseEffect({
        id: 'sp',
        kind: 'spotlight',
        center: [0.4, 0.8],
        variant: 'ring',
        color: '#fff',
        radiusM: 1.5,
        ringStyle: 'future-style',
      })
    ).toBeNull()
  })

  it.each([
    {
      id: 'sp-missing-style',
      kind: 'spotlight',
      center: [0.4, 0.8],
      variant: 'ring',
      color: '#fff',
      radiusM: 1.5,
    },
    {
      id: 'lr-missing-style',
      kind: 'linkedRings',
      nodes: [{ center: [0.2, 0.5] }, { center: [0.8, 0.5] }],
      color: '#fff',
      radiusM: 1.5,
    },
    {
      id: 'fa-missing-style',
      kind: 'formationArea',
      nodes: [
        { center: [0.2, 0.5] },
        { center: [0.5, 0.3] },
        { center: [0.8, 0.5] },
      ],
      color: '#fff',
      radiusM: 1.5,
    },
    {
      id: 'mm-missing-style',
      kind: 'manMark',
      defenderTrackId: 1,
      attackerTrackId: 2,
    },
  ])('rejects $kind without an explicit ring style', effect => {
    expect(parseEffect(effect)).toBeNull()
  })

  it('linked rings with mixed static + bound nodes', () => {
    const e: VfxEffect = {
      id: 'lr',
      kind: 'linkedRings',
      nodes: [
        { center: [0.2, 0.5], trackId: 3 },
        { center: [0.5, 0.5] },
        { center: [0.8, 0.5], trackId: 9 },
      ],
      color: '#ef4444',
      radiusM: 1.5,
      ringStyle: 'rise-shadow',
      showDistance: true,
    }
    expect(rt(e)).toEqual(e)
  })

  it('linked rings rejects a chain with fewer than two nodes', () => {
    expect(
      parseEffect({
        id: 'lr',
        kind: 'linkedRings',
        nodes: [{ center: [0.2, 0.5] }],
        color: '#fff',
        radiusM: 1.5,
      })
    ).toBeNull()
  })

  it('formation area (filled ring chain)', () => {
    const e: VfxEffect = {
      id: 'fa',
      kind: 'formationArea',
      nodes: [
        { center: [0.3, 0.4], trackId: 1 },
        { center: [0.5, 0.35] },
        { center: [0.45, 0.6], trackId: 2 },
      ],
      color: '#ef4444',
      radiusM: 1.5,
      ringStyle: 'rise-shadow',
      showDistance: true,
    }
    expect(rt(e)).toEqual(e)
  })

  it('formation area rejects fewer than three nodes', () => {
    expect(
      parseEffect({
        id: 'fa',
        kind: 'formationArea',
        nodes: [{ center: [0.3, 0.4] }, { center: [0.5, 0.5] }],
        color: '#fff',
        radiusM: 1.5,
      })
    ).toBeNull()
  })

  it('rejects the removed persisted Formation Area RGBA fill shape', () => {
    expect(
      parseEffect({
        id: 'fa-old-fill',
        kind: 'formationArea',
        nodes: [
          { center: [0.3, 0.4] },
          { center: [0.5, 0.35] },
          { center: [0.45, 0.6] },
        ],
        color: '#ef4444',
        fill: 'rgba(239,68,68,0.25)',
        radiusM: 1.5,
      })
    ).toBeNull()
  })

  it('relationship effects reject non-boolean distance options', () => {
    expect(
      parseEffect({
        id: 'mm',
        kind: 'manMark',
        defenderTrackId: 1,
        attackerTrackId: 2,
        showDistance: 'yes',
      })
    ).toBeNull()
    expect(
      parseEffect({
        id: 'lr',
        kind: 'linkedRings',
        nodes: [{ center: [0.2, 0.5] }, { center: [0.5, 0.5] }],
        color: '#fff',
        radiusM: 1.5,
        showDistance: 1,
      })
    ).toBeNull()
  })

  it('terrain line with grass-locked endpoints', () => {
    const e: VfxEffect = {
      id: 'tl',
      kind: 'terrainLine',
      a: [0.6, 0.2],
      b: [0.85, 0.9],
      aField: [52, 0],
      bField: [52, 68],
      color: '#ef4444',
      width: 4,
    }
    expect(rt(e)).toEqual(e)
  })

  it('vision cone (static wedge)', () => {
    const e: VfxEffect = {
      id: 'vc',
      kind: 'visionCone',
      apex: [0.8, 0.4],
      left: [0.4, 0.1],
      right: [0.35, 0.7],
      color: '#ef4444',
    }
    expect(rt(e)).toEqual(e)
  })

  it('vision cone rejects a missing corner', () => {
    expect(
      parseEffect({
        id: 'vc',
        kind: 'visionCone',
        apex: [0.8, 0.4],
        left: [0.4, 0.1],
        color: '#ef4444',
      })
    ).toBeNull()
  })

  it('zone with grass-lock pointsField', () => {
    const e: VfxEffect = {
      id: 'z',
      kind: 'zone',
      points: [
        [0.2, 0.2],
        [0.5, 0.2],
        [0.4, 0.5],
      ],
      pointsField: [
        [10, 10],
        [40, 10],
        [30, 40],
      ],
      color: '#facc15',
      stroke: 'rgba(250,204,21,0.95)',
      strokeWidth: 2,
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

  it.each(['not-a-color', '#12', '#ggg', 'rgba(300,0,0,1)', 'rgba(0,0,0,2)'])(
    'rejects malformed color %s',
    color => {
      expect(
        parseEffect({
          id: 'a',
          kind: 'arrow',
          start: [0, 0],
          end: [1, 1],
          color,
          width: 3,
        })
      ).toBeNull()
    }
  )

  it('rejects impractically large paint and typography dimensions', () => {
    expect(
      parseEffect({
        id: 'a',
        kind: 'arrow',
        start: [0, 0],
        end: [1, 1],
        color: '#fff',
        width: 10_000,
      })
    ).toBeNull()
    expect(
      parseEffect({
        id: 't',
        kind: 'text',
        pos: [0.5, 0.5],
        text: 'oversized',
        color: '#fff',
        fontSize: 10_000,
      })
    ).toBeNull()
    expect(
      parseEffect({
        id: 'm',
        kind: 'magnifier',
        center: [0.5, 0.5],
        radius: 0.1,
        zoom: 100,
        border: '#fff',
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
        color: '#fff',
        stroke: '#fff',
        strokeWidth: 2,
      })
    ).toBeNull()
  })

  it('rejects the removed single-track Zone shape', () => {
    expect(
      parseEffect({
        id: 'z',
        kind: 'zone',
        trackId: 7,
        points: [
          [0.1, 0.1],
          [0.3, 0.1],
          [0.2, 0.3],
        ],
        color: '#fff',
        stroke: '#fff',
        strokeWidth: 2,
      })
    ).toBeNull()
  })

  it('rejects a non-boolean Zone area option', () => {
    expect(
      parseEffect({
        id: 'z',
        kind: 'zone',
        points: [
          [0.1, 0.1],
          [0.3, 0.1],
          [0.2, 0.3],
        ],
        color: '#fff',
        stroke: '#fff',
        strokeWidth: 2,
        showArea: 'yes',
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
        id: 'a',
        kind: 'arrow',
        start: [0, 0, 0],
        end: [1, 1],
        color: '#fff',
        width: 2,
      })
    ).toBeNull()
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
      id: 'a',
      kind: 'arrow',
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
      id: 'a',
      kind: 'arrow',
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
        id: 'a',
        kind: 'arrow',
        start: [0, 0],
        end: [1, 1],
        color: '#fff',
        width: 2,
        startMs: 'soon',
      })
    ).toBeNull()
  })
})

describe('parseEffect — holdId', () => {
  const effect = {
    id: 'a',
    kind: 'arrow',
    start: [0, 0],
    end: [1, 1],
    color: '#fff',
    width: 2,
  }

  it('accepts a string holdId', () => {
    const e = parseEffect({ ...effect, holdId: 'h1' })
    expect(e).not.toBeNull()
    expect((e as { holdId?: string }).holdId).toBe('h1')
  })

  it('rejects a non-string or empty holdId', () => {
    expect(parseEffect({ ...effect, holdId: 7 })).toBeNull()
    expect(parseEffect({ ...effect, holdId: '' })).toBeNull()
  })
})

describe('parseEffect — entrance animation', () => {
  const effect = {
    id: 'a',
    kind: 'arrow',
    start: [0, 0],
    end: [1, 1],
    color: '#fff',
    width: 2,
  }

  it('treats an absent entrance as valid — that is the pre-change shape', () => {
    const e = parseEffect(effect)
    expect(e).not.toBeNull()
    expect((e as { enter?: unknown }).enter).toBeUndefined()
  })

  it('preserves a well-formed entrance bag', () => {
    const enter = { kind: 'auto', durationMs: 600, delayMs: 300 }
    const e = parseEffect({ ...effect, enter })
    expect(e).not.toBeNull()
    expect((e as { enter?: unknown }).enter).toEqual(enter)
  })

  it('accepts every declared kind', () => {
    for (const kind of ['none', 'auto', 'fade']) {
      expect(
        parseEffect({
          ...effect,
          enter: { kind, durationMs: 450, delayMs: 0 },
        })
      ).not.toBeNull()
    }
  })

  it('rejects an unknown kind, a bad duration or a bad delay', () => {
    const bad = [
      { kind: 'sweep', durationMs: 450, delayMs: 0 },
      { kind: 'auto', durationMs: 0, delayMs: 0 },
      { kind: 'auto', durationMs: -1, delayMs: 0 },
      { kind: 'auto', durationMs: 99_999, delayMs: 0 },
      { kind: 'auto', durationMs: 450, delayMs: -1 },
      { kind: 'auto', durationMs: 450, delayMs: 999_999 },
      { kind: 'auto', durationMs: 450 },
      { kind: 'auto', durationMs: Number.NaN, delayMs: 0 },
      'auto',
    ]
    for (const enter of bad) {
      expect(parseEffect({ ...effect, enter })).toBeNull()
    }
  })
})

describe('holds payload round-trip', () => {
  it('serialize → parse preserves segments', () => {
    const holds = [
      { id: 'h1', sourceMs: 5000, holdDurationMs: 3000 },
      { id: 'h2', sourceMs: 9000, holdDurationMs: 2000 },
    ]
    expect(parseHoldsPayload(JSON.parse(serializeHoldsPayload(holds)))).toEqual(
      holds
    )
  })

  it('degrades unknown versions and malformed shapes to no holds', () => {
    expect(parseHoldsPayload({ version: 99, holds: [] })).toEqual([])
    expect(parseHoldsPayload(null)).toEqual([])
    expect(parseHoldsPayload('nope')).toEqual([])
    expect(parseHoldsPayload({ version: 1, holds: 'x' })).toEqual([])
  })

  it('skips individually invalid segments', () => {
    expect(
      parseHoldsPayload({
        version: 1,
        holds: [
          { id: 'ok', sourceMs: 100, holdDurationMs: 500 },
          { id: '', sourceMs: 100, holdDurationMs: 500 },
          { id: 'neg', sourceMs: -1, holdDurationMs: 500 },
          { id: 'zero', sourceMs: 100, holdDurationMs: 0 },
        ],
      })
    ).toEqual([{ id: 'ok', sourceMs: 100, holdDurationMs: 500 }])
  })

  it('skips duplicate segment ids', () => {
    expect(
      parseHoldsPayload({
        version: 1,
        holds: [
          { id: 'h1', sourceMs: 100, holdDurationMs: 500 },
          { id: 'h1', sourceMs: 200, holdDurationMs: 600 },
        ],
      })
    ).toEqual([{ id: 'h1', sourceMs: 100, holdDurationMs: 500 }])
  })
})

describe('versioned effect payload', () => {
  const effect: VfxEffect = {
    id: 'a',
    kind: 'arrow',
    start: [0, 0],
    end: [1, 1],
    color: '#fff',
    width: 3,
  }

  it('round-trips the current envelope', () => {
    expect(
      parseEffectPayload(JSON.parse(serializeEffectPayload(effect)))
    ).toEqual(effect)
  })

  it('preserves the source frame of a pitch lock and rejects invalid lock times', () => {
    for (const groundMs of [0, 1200.5]) {
      const locked = { ...effect, groundMs }
      expect(
        parseEffectPayload(JSON.parse(serializeEffectPayload(locked)))
      ).toEqual(locked)
    }
    for (const groundMs of [-1, Infinity, NaN, '0', null]) {
      expect(
        parseEffectPayload({ version: 1, effect: { ...effect, groundMs } })
      ).toBeNull()
    }
  })

  it('reads the bare records v0.2.0 wrote, through the same schema', () => {
    // v0.2.0 (a published release) saved `JSON.stringify(effect)` with no
    // envelope. Rejecting it made every upgrading user's drawings vanish.
    const v020Arrow = {
      id: 'legacy',
      kind: 'arrow',
      start: [0.1, 0.2],
      end: [0.7, 0.4],
      color: '#facc15',
      width: 4,
      style: 'straight',
    }
    const v020Text = {
      id: 'note',
      kind: 'text',
      pos: [0.5, 0.5],
      text: 'Press here',
      color: '#fff',
      fontSize: 24,
    }
    expect(parseEffectPayload(v020Arrow)).toEqual(v020Arrow)
    expect(parseEffectPayload(v020Text)).toEqual(v020Text)
  })

  it('still rejects removed kinds, future versions and shapeless objects', () => {
    expect(
      parseEffectPayload({ id: 'x', kind: 'line', a: [0, 0], b: [1, 1] })
    ).toBeNull()
    expect(parseEffectPayload({ version: 99, effect })).toBeNull()
    expect(parseEffectPayload({ effect })).toBeNull()
  })

  it('loads a position off the picture, not one out of reach of the lock', () => {
    // Drags were not clamped before; an arrow pushed against the edge was
    // saved with an end past it and then rejected on every load.
    const offFrame = { ...effect, end: [1.08, 0.5] as [number, number] }
    expect(parseEffect(offFrame)).toEqual(offFrame)
    // A drawing on the pitch leaves the picture with the camera.
    const panned = { ...effect, end: [5, 0.5] as [number, number] }
    expect(parseEffect(panned)).toEqual(panned)
    expect(parseEffect({ ...effect, end: [50, 0.5] })).toBeNull()
  })
})

describe('parseEffect — cross-field invariants', () => {
  const arrow = {
    id: 'a',
    kind: 'arrow',
    start: [0, 0],
    end: [1, 1],
    color: '#fff',
    width: 3,
  }

  it('rejects invalid time ranges, coordinates and tracking ids', () => {
    expect(parseEffect({ ...arrow, startMs: -1 })).toBeNull()
    expect(parseEffect({ ...arrow, startMs: 200, endMs: 100 })).toBeNull()
    expect(parseEffect({ ...arrow, start: [-50, 0] })).toBeNull()
    expect(parseEffect({ ...arrow, start: [0, Number.NaN] })).toBeNull()
    expect(parseEffect({ ...arrow, groundMs: 1200.5 })).not.toBeNull()
    expect(parseEffect({ ...arrow, groundMs: -1 })).toBeNull()
    expect(parseEffect({ ...arrow, groundMs: '0' })).toBeNull()
    expect(parseEffect({ ...arrow, trackId: 1.5 })).toBeNull()
    expect(parseEffect({ ...arrow, trackId: 1, holdId: 'h1' })).toBeNull()
  })

  it('rejects unsorted or duplicate keyframe timestamps', () => {
    expect(
      parseEffect({
        ...arrow,
        keyframes: [
          { tMs: 200, start: [0, 0], end: [1, 1] },
          { tMs: 100, start: [0, 0], end: [1, 1] },
        ],
      })
    ).toBeNull()
    expect(
      parseEffect({
        ...arrow,
        keyframes: [
          { tMs: 100, start: [0, 0], end: [1, 1] },
          { tMs: 100, start: [0, 0], end: [1, 1] },
        ],
      })
    ).toBeNull()
  })
})

describe('parseEffect — arrow head/dashed/mid (PPT-style settings)', () => {
  const base = {
    id: 'a',
    kind: 'arrow',
    start: [0, 0],
    end: [1, 1],
    color: '#fff',
    width: 3,
  }

  it('accepts the split fields', () => {
    const e = parseEffect({
      ...base,
      head: 'double',
      dashed: true,
      mid: [0.4, 0.2],
    }) as { head?: string; dashed?: boolean; mid?: unknown } | null
    expect(e).not.toBeNull()
    expect(e?.head).toBe('double')
    expect(e?.dashed).toBe(true)
    expect(e?.mid).toEqual([0.4, 0.2])
  })

  it('rejects invalid head / dashed / mid shapes', () => {
    expect(parseEffect({ ...base, head: 'both' })).toBeNull()
    expect(parseEffect({ ...base, dashed: 'yes' })).toBeNull()
    expect(parseEffect({ ...base, mid: [0.4] })).toBeNull()
  })

  it('accepts only a boolean distance-label option', () => {
    expect(parseEffect({ ...base, showDistance: true })).not.toBeNull()
    expect(parseEffect({ ...base, showDistance: 'yes' })).toBeNull()
  })

  it('still accepts the legacy style field', () => {
    expect(parseEffect({ ...base, style: 'curved' })).not.toBeNull()
  })
})

describe('parseEffect — arc3d dashed', () => {
  const base = {
    id: 'a',
    kind: 'arc3d',
    start: [0, 0],
    end: [1, 1],
    color: '#fff',
    arcHeightM: 5,
    shaftWidthM: 0.5,
  }

  it('accepts an optional boolean dashed', () => {
    expect(parseEffect({ ...base })).not.toBeNull()
    const e = parseEffect({ ...base, dashed: true }) as {
      dashed?: boolean
    } | null
    expect(e?.dashed).toBe(true)
  })

  it('rejects a non-boolean dashed', () => {
    expect(parseEffect({ ...base, dashed: 'yes' })).toBeNull()
  })

  it('accepts only a boolean distance-label option', () => {
    expect(parseEffect({ ...base, showDistance: true })).not.toBeNull()
    expect(parseEffect({ ...base, showDistance: 1 })).toBeNull()
  })
})

describe('parseEffect — shine', () => {
  const base = {
    id: 'a',
    kind: 'arrow',
    start: [0, 0],
    end: [1, 1],
    color: '#fff',
    width: 3,
  }

  it('accepts a valid shine spec', () => {
    const e = parseEffect({
      ...base,
      shine: { shape: 'circle', color: '#fff' },
    }) as { shine?: { shape: string } } | null
    expect(e?.shine?.shape).toBe('circle')
  })

  it('rejects a malformed shine spec', () => {
    expect(
      parseEffect({ ...base, shine: { shape: 'blob', color: '#fff' } })
    ).toBeNull()
    expect(parseEffect({ ...base, shine: { shape: 'circle' } })).toBeNull()
    expect(
      parseEffect({
        ...base,
        shine: { shape: 'circle', color: '#fff', scale: 0.52 },
      })
    ).not.toBeNull()
    expect(
      parseEffect({
        ...base,
        shine: { shape: 'circle', color: '#fff', scale: 0.1 },
      })
    ).toBeNull()
    expect(parseEffect({ ...base, shine: 'yes' })).toBeNull()
  })

  it('rejects the removed square shine style without migrating it', () => {
    const shine = { shape: 'square', color: '#fff' }
    expect(parseEffect({ ...base, shine })).toBeNull()
    expect(shine.shape).toBe('square')
  })
})

describe('hold duration bounds on load', () => {
  it('keeps a hold saved with a runaway duration, clamped', () => {
    const holds = parseHoldsPayload({
      version: 1,
      holds: [{ id: 'h', sourceMs: 1000, holdDurationMs: 1e12 }],
    })
    expect(holds).toEqual([
      { id: 'h', sourceMs: 1000, holdDurationMs: 600_000 },
    ])
  })
})
