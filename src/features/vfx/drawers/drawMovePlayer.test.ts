import { describe, expect, it } from 'vitest'

import type { MovePlayerEffect } from '../types'
import { movePlayerTargetRect } from './drawMovePlayer'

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
})
