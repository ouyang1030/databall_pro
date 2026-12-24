import { describe, expect, it } from 'vitest'

import type { HoldSegment, TextEffect } from '../types'
import { EXIT_FADE_MS, exitAlpha } from './exitFade'

const hold: HoldSegment = { id: 'h', sourceMs: 4000, holdDurationMs: 3000 }
const drawing: TextEffect = {
  id: 't',
  kind: 'text',
  pos: [0.5, 0.5],
  text: 'Press',
  color: '#fff',
  fontSize: 24,
}

describe('exitAlpha', () => {
  it('fades a drawing of the freeze over its last moments', () => {
    const onHold = { ...drawing, holdId: 'h' }
    const at = (elapsedMs: number) =>
      exitAlpha(onHold, hold, [hold], 4000 + elapsedMs)
    expect(at(0)).toBe(1)
    expect(at(3000 - EXIT_FADE_MS)).toBe(1)
    expect(at(3000 - EXIT_FADE_MS / 2)).toBe(0.5)
    expect(at(3000)).toBe(0)
  })

  it('keeps a drawing that stays on after the freeze until its own end', () => {
    const staysOn = { ...drawing, holdId: 'h', startMs: 4000, endMs: 9000 }
    expect(exitAlpha(staysOn, hold, [hold], 6990)).toBe(1)
    // The freeze has pushed its end back by three seconds.
    const at = (presMs: number) => exitAlpha(staysOn, null, [hold], presMs)
    expect(at(12_000 - EXIT_FADE_MS)).toBe(1)
    expect(at(12_000 - EXIT_FADE_MS / 2)).toBe(0.5)
    expect(at(12_000)).toBe(0)
  })

  it('fades a drawing whose own window lies elsewhere', () => {
    const later = { ...drawing, holdId: 'h', startMs: 6000, endMs: 9000 }
    expect(exitAlpha(later, hold, [hold], 7000)).toBe(0)
  })

  it('does not stand half faded through a freeze just before its end', () => {
    const ending = { ...drawing, startMs: 0, endMs: 4100 }
    expect(exitAlpha(ending, null, [hold], 5000)).toBe(1)
    expect(exitAlpha(ending, null, [hold], 7100)).toBe(0)
  })

  it('takes at most a quarter of a short stay', () => {
    const short = { ...hold, holdDurationMs: 500 }
    const onHold = { ...drawing, holdId: 'h' }
    expect(exitAlpha(onHold, short, [short], 4375)).toBe(1)
    expect(exitAlpha(onHold, short, [short], 4437.5)).toBe(0.5)
  })

  it('leaves a drawing without an end alone', () => {
    expect(exitAlpha({ ...drawing, startMs: 0 }, null, [hold], 1e6)).toBe(1)
  })
})
