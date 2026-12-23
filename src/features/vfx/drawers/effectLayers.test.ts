import { describe, expect, it, vi } from 'vitest'

import type { FieldCalibration } from '@/lib/bindings'
import { drawLinkedRings } from './drawLinkedRings'
import { paintAboveOccluders, paintEffectLayers } from './effectLayers'
import type { DrawContext } from './types'
import type { LinkedRingsEffect, TextEffect, VfxEffect } from '../types'

/** A context that notes the order in which players are cut out of the drawing
 *  and text is written on it. */
function recordingContext() {
  const log: string[] = []
  const gradient = { addColorStop: vi.fn() }
  let composite = 'source-over'
  const stack: string[] = []
  const ctx = {
    globalAlpha: 1,
    save: () => stack.push(composite),
    restore: () => {
      composite = stack.pop() ?? composite
    },
    get globalCompositeOperation() {
      return composite
    },
    set globalCompositeOperation(value: string) {
      composite = value
    },
    fill: () => {
      if (composite === 'destination-out') log.push('cut out player')
    },
    fillText: (text: string) => log.push(`write ${text}`),
    measureText: () => ({ width: 40 }),
    createRadialGradient: () => gradient,
    createLinearGradient: () => gradient,
  }
  for (const name of [
    'beginPath',
    'closePath',
    'moveTo',
    'lineTo',
    'stroke',
    'ellipse',
    'arc',
    'roundRect',
    'clip',
    'translate',
    'scale',
  ]) {
    Object.assign(ctx, { [name]: () => undefined })
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, log }
}

const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1]

function drawContext(): DrawContext {
  return {
    dims: { width: 100, height: 100, dpr: 1 },
    currentMs: 0,
    animationMs: 0,
    video: null,
    source: { width: 100, height: 100 },
    calibration: {
      homography: identity,
      inverseHomography: identity,
    } as unknown as FieldCalibration,
    detections: [
      { cls: 'player', trackId: 1, conf: 1, bbox: [0.4, 0.3, 0.1, 0.3] },
    ],
  }
}

const chain: LinkedRingsEffect = {
  id: 'chain',
  kind: 'linkedRings',
  nodes: [{ center: [0.2, 0.5] }, { center: [0.7, 0.5] }],
  color: '#ef4444',
  radiusM: 1.5,
  ringStyle: 'rise-shadow',
  showDistance: true,
}
const text: TextEffect = {
  id: 'text',
  kind: 'text',
  pos: [0.5, 0.5],
  text: 'note',
  color: '#fff',
  fontSize: 24,
}

describe('paintEffectLayers', () => {
  it('writes a ground effect’s distance after the players are cut out', () => {
    const { ctx, log } = recordingContext()
    const dctx = drawContext()
    paintEffectLayers(ctx, [text, chain], dctx, (effect: VfxEffect) => {
      if (effect.kind === 'linkedRings') drawLinkedRings(ctx, effect, dctx)
      else log.push(`draw ${effect.kind}`)
      return true
    })
    expect(log).toHaveLength(3)
    expect(log[0]).toBe('cut out player')
    expect(log[1]).toMatch(/^write 50/)
    expect(log[2]).toBe('draw text')
  })

  it('cuts nobody out when nothing lies on the pitch now', () => {
    const { ctx, log } = recordingContext()
    // The text is drawn above players; the chain is not visible at this time.
    paintEffectLayers(
      ctx,
      [text, chain],
      drawContext(),
      effect => effect.kind === 'text'
    )
    expect(log).toEqual([])
  })

  it('leaves later drawing with the same context unqueued', () => {
    const { ctx, log } = recordingContext()
    const dctx = drawContext()
    paintEffectLayers(ctx, [], dctx, () => false)
    paintAboveOccluders(ctx, dctx, () => log.push('preview label'))
    expect(log).toContain('preview label')
  })

  it('paints a held-back label at the opacity its effect was drawn with', () => {
    const { ctx } = recordingContext()
    const dctx = drawContext()
    let labelAlpha = 0
    paintEffectLayers(ctx, [chain], dctx, () => {
      ctx.globalAlpha = 0.4
      paintAboveOccluders(ctx, dctx, () => {
        labelAlpha = ctx.globalAlpha
      })
      ctx.globalAlpha = 1
      return true
    })
    expect(labelAlpha).toBe(0.4)
  })
})
