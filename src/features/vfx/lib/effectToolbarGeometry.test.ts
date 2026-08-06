import { describe, expect, it } from 'vitest'

import type { ArrowEffect } from '../types'
import { effectToolbarPosition } from './effectToolbarGeometry'

const effect: ArrowEffect = {
  id: 'a',
  kind: 'arrow',
  start: [0.2, 0.5],
  end: [0.4, 0.7],
  color: '#fff',
  width: 3,
}

describe('effectToolbarPosition', () => {
  it('centres above resolved geometry', () => {
    expect(
      effectToolbarPosition(effect, { width: 1000, height: 500, dpr: 1 })
    ).toEqual({ left: 300, top: 206 })
  })

  it('clamps inside the video frame', () => {
    expect(
      effectToolbarPosition(
        { ...effect, start: [0, 0], end: [0, 0] },
        { width: 100, height: 50, dpr: 1 }
      )
    ).toEqual({ left: 4, top: 4 })
  })
})
