import { describe, expect, it } from 'vitest'

import type { Detection, LinkedRingNode } from '../types'
import { resolveRingCenters, resolveRingNodes } from './drawLinkedRings'

/** Player box whose feet (bottom-centre) land on `feet`. */
function player(trackId: number, feet: [number, number]): Detection {
  const w = 0.05
  const h = 0.12
  return {
    cls: 'player',
    trackId,
    bbox: [feet[0] - w / 2, feet[1] - h, w, h],
    conf: 0.9,
  }
}

const nodes: LinkedRingNode[] = [
  { center: [0.1, 0.1], trackId: 7 },
  { center: [0.9, 0.9] },
]

describe('resolveRingCenters', () => {
  it('leaves a static node at its stored centre', () => {
    const centers = resolveRingCenters(nodes, [player(7, [0.5, 0.5])])
    expect(centers[1]).toEqual([0.9, 0.9])
  })

  it('rides a bound node on the live feet from the sampled frame', () => {
    const centers = resolveRingCenters(nodes, [player(7, [0.5, 0.5])])
    expect(centers[0]?.[0]).toBeCloseTo(0.5)
    expect(centers[0]?.[1]).toBeCloseTo(0.5)
  })

  it('prefers the interpolated anchor over the sampled frame', () => {
    // Between tracking samples the raw detections are stale — a bound ring must
    // use the interpolated anchor, otherwise it stutters (or, with no sample
    // for that track this frame, sits still at its stored centre).
    const centers = resolveRingCenters(nodes, [player(7, [0.5, 0.5])], id =>
      id === 7 ? { feet: [0.42, 0.61], opacity: 0.7 } : null
    )
    expect(centers[0]).toEqual([0.42, 0.61])
  })

  it('does not snap a missing exact-time track to a sampled or stored pose', () => {
    const resolved = resolveRingNodes(
      nodes,
      [player(7, [0.5, 0.5])],
      () => null
    )
    expect(resolved[0]).toEqual({ center: [0.1, 0.1], opacity: 0 })
  })

  it('carries grace opacity from the exact-time resolver', () => {
    const resolved = resolveRingNodes(nodes, [], id =>
      id === 7 ? { feet: [0.3, 0.4], opacity: 0.35 } : null
    )
    expect(resolved[0]).toEqual({ center: [0.3, 0.4], opacity: 0.35 })
  })
})
