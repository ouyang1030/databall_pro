import { describe, expect, it } from 'vitest'

import { isDynamicEffect, isTrackableEffect } from './effectClassify'
import type {
  ArrowEffect,
  FreeFormEffect,
  LinkedRingsEffect,
  ManMarkEffect,
  MovePlayerEffect,
  PlayerPlateEffect,
  SpotlightEffect,
  TextEffect,
  TimerEffect,
  ZoneEffect,
} from '../types'

const arrow = (extra: Partial<ArrowEffect> = {}): ArrowEffect => ({
  id: 'a',
  kind: 'arrow',
  start: [0.1, 0.1],
  end: [0.4, 0.4],
  color: '#facc15',
  width: 4,
  ...extra,
})

const freeForm: FreeFormEffect = {
  id: 'ff',
  kind: 'freeForm',
  points: [
    [0.1, 0.1],
    [0.2, 0.3],
  ],
  color: '#facc15',
  width: 3,
}

const text = (extra: Partial<TextEffect> = {}): TextEffect => ({
  id: 't',
  kind: 'text',
  pos: [0.5, 0.5],
  text: 'hi',
  color: '#fff',
  fontSize: 18,
  ...extra,
})

const timer = (extra: Partial<TimerEffect> = {}): TimerEffect => ({
  id: 'timer',
  kind: 'timer',
  pos: [0.5, 0.5],
  color: '#fff',
  fontSize: 28,
  segments: [],
  ...extra,
})

const movePlayer: MovePlayerEffect = {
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

const zone = (extra: Partial<ZoneEffect> = {}): ZoneEffect => ({
  id: 'z',
  kind: 'zone',
  points: [
    [0.1, 0.1],
    [0.3, 0.1],
    [0.3, 0.3],
  ],
  color: '#000',
  stroke: '#0f0',
  strokeWidth: 2,
  ...extra,
})

const manMark: ManMarkEffect = {
  id: 'm',
  kind: 'manMark',
  defenderTrackId: 1,
  attackerTrackId: 2,
  ringStyle: 'rise-shadow',
}

const spotlight = (extra: Partial<SpotlightEffect> = {}): SpotlightEffect => ({
  id: 's',
  kind: 'spotlight',
  center: [0.5, 0.8],
  variant: 'ring',
  color: '#22d3ee',
  radiusM: 1.5,
  ringStyle: 'rise-shadow',
  ...extra,
})

const playerPlate: PlayerPlateEffect = {
  id: 'plate',
  kind: 'playerPlate',
  teamId: 'home-id',
  playerId: 'p9',
  number: '9',
  name: null,
  color: '#ef4444',
  showSpeed: true,
}

describe('isDynamicEffect', () => {
  it('is static for an un-anchored effect', () => {
    expect(isDynamicEffect(arrow())).toBe(false)
    expect(isDynamicEffect(zone())).toBe(false)
  })

  it('is dynamic once anchored to a player track', () => {
    expect(isDynamicEffect(zone({ trackId: 7 }))).toBe(false)
    expect(isDynamicEffect(zone({ pointTrackIds: [7, null, 11] }))).toBe(true)
    expect(isDynamicEffect(text({ trackId: 3 }))).toBe(true)
  })

  it('keeps legacy Man Marking dynamic but honours a static snapshot', () => {
    expect(isDynamicEffect(manMark)).toBe(true)
    expect(
      isDynamicEffect({
        ...manMark,
        tracking: false,
        defenderCenter: [0.2, 0.8],
        attackerCenter: [0.6, 0.75],
      })
    ).toBe(false)
  })

  it('treats a man-mark as always dynamic', () => {
    expect(isDynamicEffect(manMark)).toBe(true)
  })

  it('treats a keyframed arrow as static (animation is not tracking)', () => {
    expect(
      isDynamicEffect(
        arrow({ keyframes: [{ tMs: 0, start: [0, 0], end: [0.2, 0.2] }] })
      )
    ).toBe(false)
  })

  it('always treats free-form strokes as static', () => {
    expect(isDynamicEffect(freeForm)).toBe(false)
  })

  it('treats a timer as dynamic after recording starts', () => {
    expect(isDynamicEffect(timer())).toBe(false)
    expect(isDynamicEffect(timer({ segments: [{ startMs: 1_000 }] }))).toBe(
      true
    )
    expect(
      isDynamicEffect(timer({ segments: [{ startMs: 1_000, endMs: 2_000 }] }))
    ).toBe(true)
  })

  it('always treats move-player as a static snapshot', () => {
    expect(isDynamicEffect(movePlayer)).toBe(false)
  })
})

describe('isTrackableEffect', () => {
  it('offers tracking for anchorable non-arrow effects', () => {
    expect(isTrackableEffect(text())).toBe(true)
    expect(isTrackableEffect(zone())).toBe(true)
  })

  it('never offers tracking for the three arrow shapes', () => {
    expect(isTrackableEffect(arrow())).toBe(false)
  })

  it('never offers tracking for free-form strokes', () => {
    expect(isTrackableEffect(freeForm)).toBe(false)
  })

  it('does not offer player tracking for a timer', () => {
    expect(isTrackableEffect(timer())).toBe(false)
  })

  it('does not offer player tracking for a move-player snapshot', () => {
    expect(isTrackableEffect(movePlayer)).toBe(false)
  })

  it('does not offer tracking for a man-mark (already player-bound)', () => {
    expect(isTrackableEffect(manMark)).toBe(false)
  })

  it('follows with a player plate without offering to', () => {
    expect(isDynamicEffect(playerPlate)).toBe(true)
    expect(isTrackableEffect(playerPlate)).toBe(false)
  })

  it('offers tracking for a spotlight (static or player-following)', () => {
    expect(isTrackableEffect(spotlight())).toBe(true)
    expect(isDynamicEffect(spotlight())).toBe(false)
    expect(isDynamicEffect(spotlight({ trackId: 9 }))).toBe(true)
  })

  it('does not offer the single-track toggle for linked rings', () => {
    const linked: LinkedRingsEffect = {
      id: 'lr',
      kind: 'linkedRings',
      nodes: [{ center: [0.2, 0.5] }, { center: [0.8, 0.5] }],
      color: '#fff',
      radiusM: 1.5,
      ringStyle: 'rise-shadow',
    }
    expect(isTrackableEffect(linked)).toBe(false)
    // Static chain → static; a single bound node makes the whole thing dynamic.
    expect(isDynamicEffect(linked)).toBe(false)
    expect(
      isDynamicEffect({
        ...linked,
        nodes: [{ center: [0.2, 0.5], trackId: 4 }, { center: [0.8, 0.5] }],
      })
    ).toBe(true)
  })
})
