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

  it('has no place for a drawing outside the picture', () => {
    const dims = { width: 1000, height: 500, dpr: 1 }
    const left = { ...effect, start: [-0.4, 0.5], end: [-0.1, 0.7] } as const
    expect(effectToolbarPosition(left, dims)).toBeNull()
    // One end still in the picture.
    const leaving = { ...left, end: [0.1, 0.7] } as const
    expect(effectToolbarPosition(leaving, dims)).not.toBeNull()
  })

  it('keeps all of the bar in the picture', () => {
    const at = (x: number, y: number) =>
      effectToolbarPosition(
        { ...effect, start: [x, y], end: [x, y] },
        { width: 1000, height: 500, dpr: 1 }
      )
    // `left` is the middle of a bar that is up to 184 px wide.
    expect(at(0, 0)).toEqual({ left: 96, top: 4 })
    expect(at(1, 1)).toEqual({ left: 904, top: 456 })
  })
})
