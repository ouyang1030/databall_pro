import { describe, expect, it, vi } from 'vitest'

import type { FieldCalibration } from '@/lib/bindings'
import type { Arc3dEffect } from '../types'
import { drawArc3d } from './drawArc3d'

const W = 960
const H = 540
/** A flat test pitch: 105 × 68 m over the frame, seen straight from above. */
const calibration = {
  homography: [105 / W, 0, 0, 0, 68 / H, 0, 0, 0, 1],
  inverseHomography: [W / 105, 0, 0, 0, H / 68, 0, 0, 0, 1],
} as unknown as FieldCalibration

const lob: Arc3dEffect = {
  id: 'lob',
  kind: 'arc3d',
  start: [0.2, 0.7],
  end: [0.8, 0.7],
  color: '#facc15',
  arcHeightM: 8,
  shaftWidthM: 0.6,
}

/** Draw the lob and report its arrow tip and the ground shadow's colour. */
function draw(reveal: number) {
  let shadowColor = ''
  const moveTo = vi.fn<(x: number, y: number) => void>()
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo,
    lineTo: vi.fn(),
    fill: vi.fn(),
    setLineDash: vi.fn(),
    createLinearGradient: () => ({ addColorStop: vi.fn() }),
    strokeStyle: '',
    stroke: () => {
      shadowColor = String(ctx.strokeStyle)
    },
  }
  drawArc3d(ctx as unknown as CanvasRenderingContext2D, lob, {
    dims: { width: W, height: H, dpr: 1 },
    currentMs: 0,
    video: null,
    source: { width: W, height: H },
    calibration,
    detections: [],
    reveal,
  })
  // Paths: ground shadow, ribbon, then the arrowhead starting at its tip.
  const [x = NaN, y = NaN] = moveTo.mock.calls[2] ?? []
  return { tip: [x, y] as const, shadowColor }
}

describe('drawArc3d', () => {
  it('lands on its end point', () => {
    expect(draw(1).tip[0]).toBeCloseTo(0.8 * W)
    expect(draw(1).tip[1]).toBeCloseTo(0.7 * H)
  })

  it('moves its tip on every frame while it grows', () => {
    // 32 samples along the arc: steps of 1/200 used to land on the same one
    // about six frames running.
    const xs = Array.from({ length: 100 }, (_, i) => draw(0.4 + i / 200).tip[0])
    for (let i = 1; i < xs.length; i++) {
      const step = (xs[i] ?? 0) - (xs[i - 1] ?? 0)
      expect(step).toBeCloseTo((0.6 * W) / 200)
    }
  })

  it('casts a translucent shadow', () => {
    expect(draw(1).shadowColor).toBe('rgba(137, 112, 11, 0.5)')
  })
})
