import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { GeometryContext } from '@/features/vfx/drawers/types'
import type {
  Detection,
  LinkedRingsEffect,
  Vec2Norm,
  VfxEffect,
  ZoneEffect,
} from '@/features/vfx/types'
import { useVfxStore } from '@/shared/stores/vfxStore'
import { applyPointFollow, bindPointsWhenReady } from './followBinding'

/** A player whose feet are at `feet`. */
const player = (trackId: number, [x, y]: Vec2Norm): Detection => ({
  cls: 'player',
  conf: 0.9,
  bbox: [x - 0.02, y - 0.1, 0.04, 0.1],
  trackId,
})

/** The camera has moved: everything is 0.3 further to the right. */
const geometry = (detections: Detection[]): GeometryContext => ({
  calibration: null,
  source: null,
  video: null,
  detections,
  pictureMapFrom:
    () =>
    ([x, y]) => [x + 0.3, y],
})

const chain: LinkedRingsEffect = {
  id: 'chain',
  kind: 'linkedRings',
  nodes: [{ center: [0.1, 0.5] }, { center: [0.3, 0.5] }],
  color: '#fff',
  radiusM: 1.5,
  ringStyle: 'rise-shadow',
  groundMs: 1000,
}
const zone: ZoneEffect = {
  id: 'zone',
  kind: 'zone',
  points: [
    [0.1, 0.5],
    [0.3, 0.5],
    [0.2, 0.8],
  ],
  color: '#fff',
  stroke: '#fff',
  strokeWidth: 2,
  groundMs: 1000,
}

const stored = (id: string) => {
  const effect = useVfxStore.getState().effects.find(e => e.id === id)
  if (!effect) throw new Error(`no effect ${id}`)
  return effect
}
const load = (effects: VfxEffect[]) =>
  useVfxStore.getState().setEffects(effects)

afterEach(() => load([]))

describe('applyPointFollow', () => {
  it('finds the players under a chain where it is on this frame', () => {
    load([chain])
    // On its own frame the first ring lay at 0.1; here it is at 0.4.
    const frame = {
      geometry: geometry([player(4, [0.4, 0.51])]),
      atMs: 5000,
    }
    expect(applyPointFollow(chain, true, frame)).toBe(true)
    const next = stored('chain') as LinkedRingsEffect
    expect(next.nodes[0]).toEqual({ center: [0.4, 0.51], trackId: 4 })
    // The ring without a player stays on its spot of the pitch.
    expect(next.nodes[1]).toEqual({ center: [0.6, 0.5] })
    expect(next).toMatchObject({ groundMs: 5000, startMs: 5000 })
  })

  it('does the same for the corners of a zone', () => {
    load([zone])
    const frame = {
      geometry: geometry([player(4, [0.6, 0.51])]),
      atMs: 5000,
    }
    expect(applyPointFollow(zone, true, frame)).toBe(true)
    const next = stored('zone') as ZoneEffect
    expect(next.pointTrackIds).toEqual([null, 4, null])
    expect(next.points[0]?.[0]).toBeCloseTo(0.4)
    expect(next.points[1]).toEqual([0.6, 0.51])
    expect(next.groundMs).toBe(5000)
  })

  it('reports when nobody stands under it', () => {
    load([chain])
    const frame = { geometry: geometry([player(4, [0.9, 0.9])]), atMs: 5000 }
    expect(applyPointFollow(chain, true, frame)).toBe(false)
  })
})

describe('bindPointsWhenReady', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('waits for the players of the frame on screen', () => {
    load([chain])
    let detections: Detection[] = []
    const done = vi.fn()
    bindPointsWhenReady(
      'chain',
      () => ({ geometry: geometry(detections), atMs: 5000 }),
      done
    )
    vi.advanceTimersByTime(600)
    expect(done).not.toHaveBeenCalled()
    detections = [player(4, [0.4, 0.51])]
    vi.advanceTimersByTime(150)
    expect(done).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('gives up after a while', () => {
    load([chain])
    const done = vi.fn()
    bindPointsWhenReady(
      'chain',
      () => ({ geometry: geometry([]), atMs: 5000 }),
      done
    )
    vi.advanceTimersByTime(4000)
    expect(done).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('says nothing once it was called off', () => {
    load([chain])
    const done = vi.fn()
    const cancel = bindPointsWhenReady(
      'chain',
      () => ({ geometry: geometry([]), atMs: 5000 }),
      done
    )
    cancel()
    vi.advanceTimersByTime(4000)
    expect(done).not.toHaveBeenCalled()
  })
})
