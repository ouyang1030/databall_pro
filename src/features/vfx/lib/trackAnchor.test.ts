import { describe, expect, it } from 'vitest'

import {
  anchorEffectToFeet,
  feetOfTrack,
  hitTestPlayerAt,
  hitTestVisiblePlayerAt,
  snapPointToVisiblePlayerFeet,
} from './trackAnchor'
import type {
  ArrowEffect,
  Detection,
  SpotlightEffect,
  TextEffect,
} from '../types'

const player = (
  trackId: number | undefined,
  bbox: [number, number, number, number],
  cls: Detection['cls'] = 'player'
): Detection => ({ trackId, cls, bbox, conf: 0.9 })

describe('hitTestPlayerAt', () => {
  const dets = [
    player(1, [0.1, 0.1, 0.1, 0.2]),
    player(2, [0.5, 0.5, 0.1, 0.2]),
  ]

  it('returns the player whose bbox contains the point', () => {
    expect(hitTestPlayerAt(dets, [0.15, 0.2])?.trackId).toBe(1)
    expect(hitTestPlayerAt(dets, [0.55, 0.6])?.trackId).toBe(2)
  })

  it('returns null when the point is outside every box', () => {
    expect(hitTestPlayerAt(dets, [0.9, 0.9])).toBeNull()
  })

  it('ignores untracked and non-player detections', () => {
    const noise = [
      player(undefined, [0, 0, 1, 1]),
      player(3, [0, 0, 1, 1], 'referee'),
    ]
    expect(hitTestPlayerAt(noise, [0.5, 0.5])).toBeNull()
  })

  it('lets static snapshot tools pick an untracked visible player', () => {
    const detections = [player(undefined, [0.1, 0.1, 0.2, 0.4])]
    expect(hitTestVisiblePlayerAt(detections, [0.2, 0.3])?.cls).toBe('player')
  })

  it('snaps a static ring click to visible player feet without requiring a track', () => {
    const detections = [player(undefined, [0.1, 0.1, 0.2, 0.4])]
    expect(snapPointToVisiblePlayerFeet(detections, [0.2, 0.3])).toEqual([
      0.2, 0.5,
    ])
    const grass: readonly [number, number] = [0.8, 0.8]
    expect(snapPointToVisiblePlayerFeet(detections, grass)).toBe(grass)
  })
})

describe('anchorEffectToFeet', () => {
  it('translates an arrow so its start sits at the feet, preserving the vector', () => {
    const arrow: ArrowEffect = {
      id: 'a',
      kind: 'arrow',
      start: [0.2, 0.2],
      end: [0.3, 0.2],
      color: '#fff',
      width: 3,
    }
    const out = anchorEffectToFeet(arrow, [0.5, 0.6]) as ArrowEffect
    expect(out.start).toEqual([0.5, 0.6])
    // end keeps the same offset from start (+0.1 in x).
    expect(out.end[0]).toBeCloseTo(0.6, 6)
    expect(out.end[1]).toBeCloseTo(0.6, 6)
  })

  it('drops keyframes so the track drives a bound arrow', () => {
    const arrow: ArrowEffect = {
      id: 'a',
      kind: 'arrow',
      start: [0, 0],
      end: [0.1, 0],
      color: '#fff',
      width: 3,
      keyframes: [{ tMs: 0, start: [0, 0], end: [0.1, 0] }],
    }
    const out = anchorEffectToFeet(arrow, [0.5, 0.5]) as ArrowEffect
    expect(out.keyframes).toBeUndefined()
  })

  it('moves a text effect to the feet', () => {
    const text: TextEffect = {
      id: 't',
      kind: 'text',
      pos: [0.1, 0.1],
      text: 'x',
      color: '#fff',
      fontSize: 18,
    }
    const out = anchorEffectToFeet(text, [0.4, 0.7]) as TextEffect
    expect(out.pos).toEqual([0.4, 0.7])
  })

  it('re-centres a spotlight on the feet so it follows the player', () => {
    const spot: SpotlightEffect = {
      id: 's',
      kind: 'spotlight',
      center: [0.1, 0.1],
      trackId: 7,
      variant: 'ring',
      color: '#22d3ee',
      radiusM: 1.5,
      ringStyle: 'rise-shadow',
    }
    const out = anchorEffectToFeet(spot, [0.5, 0.6]) as SpotlightEffect
    expect(out.center).toEqual([0.5, 0.6])
  })
})

describe('feetOfTrack', () => {
  const dets = [player(7, [0.2, 0.3, 0.1, 0.4])]
  it('returns the tracked player feet', () => {
    expect(feetOfTrack(dets, 7)).toEqual([0.25, 0.7])
  })
  it('returns null when the track is absent', () => {
    expect(feetOfTrack(dets, 99)).toBeNull()
  })
})
