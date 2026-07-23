import { describe, expect, it } from 'vitest'

import type { MovePlayerEffect } from '../types'
import {
  movePlayerArrowEffect,
  movePlayerArrowTip,
  movePlayerTargetRect,
} from './drawMovePlayer'

const effect: MovePlayerEffect = {
  id: 'move',
  kind: 'movePlayer',
  source: [0.2, 0.8],
  target: [0.6, 0.7],
  cutoutDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
  cutoutSize: [0.1, 0.2],
  cutoutAnchor: [0.5, 1],
  arrowColor: '#ef4444',
  arrowWidth: 5,
}

describe('movePlayerTargetRect', () => {
  it('places the captured feet exactly at the target point', () => {
    const rect = movePlayerTargetRect(effect, {
      width: 1000,
      height: 500,
      dpr: 1,
    })
    expect(rect).toEqual({ x: 550, y: 250, w: 100, h: 100 })
    expect(rect.x + effect.cutoutAnchor[0] * rect.w).toBe(600)
    expect(rect.y + effect.cutoutAnchor[1] * rect.h).toBe(350)
  })

  it('stops the arrow before the target player instead of at their feet', () => {
    const vertical: MovePlayerEffect = {
      ...effect,
      source: [0.6, 0.1],
      target: [0.6, 0.7],
    }
    const dims = { width: 1000, height: 500, dpr: 1 }
    const rect = movePlayerTargetRect(vertical, dims)
    const tip = movePlayerArrowTip(vertical, dims)

    expect(tip[0]).toBeCloseTo(600)
    expect(tip[1]).toBeLessThan(rect.y + rect.h * 0.12)
    expect(tip[1]).toBeGreaterThan(vertical.source[1] * dims.height)
  })

  it('uses a Basic Arrow look with a forced shine', () => {
    const dims = { width: 1000, height: 500, dpr: 1 }
    const tip = movePlayerArrowTip(effect, dims)
    const arrow = movePlayerArrowEffect(effect, dims)

    expect(arrow).toMatchObject({
      kind: 'arrow',
      start: effect.source,
      color: effect.arrowColor,
      width: 4,
      head: 'single',
      shine: { shape: 'circle', color: '#ffffff', scale: 0.52 },
    })
    expect(arrow.end[0]).toBeCloseTo(tip[0] / dims.width)
    expect(arrow.end[1]).toBeCloseTo(tip[1] / dims.height)
  })
})
