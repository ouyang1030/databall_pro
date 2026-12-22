import { describe, expect, it } from 'vitest'

import type { HoldSegment, TextEffect } from '../types'
import { HOLD_EXIT_FADE_MS, holdExitAlpha } from './holdExit'

const hold: HoldSegment = { id: 'h', sourceMs: 4000, holdDurationMs: 3000 }
const drawing: TextEffect = {
  id: 't',
  kind: 'text',
  pos: [0.5, 0.5],
  text: 'Press',
  color: '#fff',
  fontSize: 24,
  holdId: 'h',
}

describe('holdExitAlpha', () => {
  it('fades a drawing of the freeze over its last moments', () => {
    expect(holdExitAlpha(drawing, hold, 0)).toBe(1)
    expect(holdExitAlpha(drawing, hold, 3000 - HOLD_EXIT_FADE_MS)).toBe(1)
    expect(holdExitAlpha(drawing, hold, 3000 - HOLD_EXIT_FADE_MS / 2)).toBe(0.5)
    expect(holdExitAlpha(drawing, hold, 3000)).toBe(0)
  })

  it('keeps a drawing that stays on after the freeze', () => {
    const staysOn = { ...drawing, startMs: 4000, endMs: 9000 }
    expect(holdExitAlpha(staysOn, hold, 2990)).toBe(1)
  })

  it('fades a drawing whose own window lies elsewhere', () => {
    const later = { ...drawing, startMs: 6000, endMs: 9000 }
    expect(holdExitAlpha(later, hold, 3000)).toBe(0)
  })

  it('takes at most a quarter of a short freeze', () => {
    const short = { ...hold, holdDurationMs: 500 }
    expect(holdExitAlpha(drawing, short, 375)).toBe(1)
    expect(holdExitAlpha(drawing, short, 437.5)).toBe(0.5)
  })
})
