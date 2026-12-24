import { describe, expect, it } from 'vitest'

import type { GeometryContext } from '../drawers/types'
import type { ArrowEffect, SpotlightEffect, Vec2Norm } from '../types'
import { letGoOnFrame, placeOnFrame } from './drawnGeometry'
import { hitTestEffects } from './hitTest'

/** The camera has moved: everything is 0.3 further to the right. */
const panned = ([x, y]: Vec2Norm): Vec2Norm => [x + 0.3, y]
const context = (over: Partial<GeometryContext> = {}): GeometryContext => ({
  calibration: null,
  source: null,
  video: null,
  detections: [],
  pictureMapFrom: sourceMs => (sourceMs === 5000 ? point => point : panned),
  ...over,
})

const ring: SpotlightEffect = {
  id: 'ring',
  kind: 'spotlight',
  variant: 'ring',
  center: [0.2, 0.5],
  radiusM: 1.5,
  color: '#fff',
  ringStyle: 'rise-shadow',
  groundMs: 1000,
}

describe('letGoOnFrame', () => {
  const following = { ...ring, trackId: 7 }

  it('leaves the drawing where its player stands, locked to that frame', () => {
    const ctx = context({
      trackAnchorAt: () => ({ feet: [0.6, 0.7], opacity: 1 }),
    })
    const released = { ...following, ...letGoOnFrame(following, ctx, 5000) }
    expect(released).toEqual({
      ...ring,
      center: [0.6, 0.7],
      trackId: undefined,
      groundMs: 5000,
    })
    expect(placeOnFrame(released as SpotlightEffect, ctx)?.effect).toEqual(
      released
    )
  })

  it('does not lock one that lay on the screen', () => {
    const free = { ...following, groundMs: undefined }
    const ctx = context({
      trackAnchorAt: () => ({ feet: [0.6, 0.7], opacity: 1 }),
    })
    expect(letGoOnFrame(free, ctx, 5000)).toMatchObject({
      center: [0.6, 0.7],
      groundMs: undefined,
    })
  })

  it('puts it back where it was bound when the player is gone', () => {
    const change = letGoOnFrame(
      following,
      context({ trackAnchorAt: () => null }),
      5000
    )
    expect(change).toEqual({ trackId: undefined })
  })
})

describe('hitTestEffects on another frame', () => {
  const arrow: ArrowEffect = {
    id: 'arrow',
    kind: 'arrow',
    start: [0.1, 0.2],
    end: [0.3, 0.2],
    color: '#fff',
    width: 3,
    groundMs: 1000,
  }
  const hit = (effect: ArrowEffect, point: Vec2Norm) =>
    hitTestEffects(
      [effect],
      point,
      { width: 1000, height: 500, dpr: 1 },
      new Map(),
      6,
      context()
    )?.id

  it('finds a locked drawing where it is drawn, not where it was put', () => {
    expect(hit(arrow, [0.5, 0.2])).toBe('arrow')
    expect(hit(arrow, [0.2, 0.2])).toBeUndefined()
  })

  it('finds one on the screen where it was put', () => {
    const free = { ...arrow, groundMs: undefined }
    expect(hit(free, [0.2, 0.2])).toBe('arrow')
    expect(hit(free, [0.5, 0.2])).toBeUndefined()
  })
})
