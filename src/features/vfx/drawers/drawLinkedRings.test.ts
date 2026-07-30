import { describe, expect, it, vi } from 'vitest'

import type { Detection, LinkedRingNode } from '../types'
import {
  resolveRingCenters,
  resolveRingNodes,
  strokeRingChain,
} from './drawLinkedRings'
import type { DrawContext } from './types'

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

function ringContext(): CanvasRenderingContext2D {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: '',
    lineCap: '',
    shadowColor: '',
    shadowBlur: 0,
    globalAlpha: 1,
  } as unknown as CanvasRenderingContext2D
}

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
    expect(resolved[0]).toEqual({
      center: [0.1, 0.1],
      opacity: 0,
      tracked: true,
    })
  })

  it('carries grace opacity from the exact-time resolver', () => {
    const resolved = resolveRingNodes(nodes, [], id =>
      id === 7 ? { feet: [0.3, 0.4], opacity: 0.35 } : null
    )
    expect(resolved[0]).toEqual({
      center: [0.3, 0.4],
      opacity: 0.35,
      tracked: true,
    })
  })

  it('uses the selected colour for chain connectors and ring contours', () => {
    const strokeStyles: string[] = []
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      ellipse: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      set strokeStyle(value: string | CanvasGradient | CanvasPattern) {
        if (typeof value === 'string') strokeStyles.push(value)
      },
      fillStyle: '',
      lineWidth: 1,
      lineJoin: '',
      lineCap: '',
      shadowColor: '',
      shadowBlur: 0,
      globalAlpha: 1,
    } as unknown as CanvasRenderingContext2D
    const dctx: DrawContext = {
      dims: { width: 200, height: 100, dpr: 1 },
      currentMs: 1000,
      video: null,
      source: null,
      calibration: null,
      detections: [],
    }

    strokeRingChain(
      ctx,
      [
        { center: [0.2, 0.5], opacity: 1, tracked: false },
        { center: [0.8, 0.5], opacity: 1, tracked: false },
      ],
      '#3b82f6',
      1.5,
      dctx,
      { ringStyle: 'rise-shadow' }
    )

    expect(strokeStyles).toContain('#3b82f6')
    expect(
      strokeStyles.some(value => value.startsWith('rgba(59, 130, 246,'))
    ).toBe(true)
  })

  it('uses one paused 900 ms entrance for every static chain ring', () => {
    const resolved = [
      { center: [0.2, 0.5], opacity: 1, tracked: false },
      { center: [0.8, 0.5], opacity: 1, tracked: false },
    ] as const
    const baseContext: DrawContext = {
      dims: { width: 200, height: 100, dpr: 1 },
      currentMs: 1000,
      video: {
        paused: true,
        videoWidth: 0,
        videoHeight: 0,
      } as HTMLVideoElement,
      source: null,
      calibration: null,
      detections: [],
      revealElapsedMs: 0,
    }

    const start = ringContext()
    strokeRingChain(start, resolved, '#3b82f6', 1.5, baseContext, {
      ringStyle: 'rise-shadow',
      startMs: 1000,
    })
    expect(start.ellipse).not.toHaveBeenCalled()

    const midway = ringContext()
    strokeRingChain(
      midway,
      resolved,
      '#3b82f6',
      1.5,
      { ...baseContext, revealElapsedMs: 450 },
      { ringStyle: 'rise-shadow', startMs: 1000 }
    )
    expect(midway.ellipse).toHaveBeenCalled()
  })
})
