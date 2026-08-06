import { describe, expect, it } from 'vitest'

import type { VfxEffect } from '../types'
import {
  hasContinuousPausedDraftAnimation,
  hasContinuousPausedEffectAnimation,
} from './pausedAnimation'

const arrow = (shine = false): VfxEffect => ({
  id: 'a',
  kind: 'arrow',
  start: [0, 0],
  end: [1, 1],
  color: '#fff',
  width: 3,
  ...(shine ? { shine: { shape: 'circle' as const, color: '#fff' } } : {}),
})

describe('paused animation demand', () => {
  it('does not keep rAF alive for a completed static effect', () => {
    expect(hasContinuousPausedEffectAnimation([arrow()])).toBe(false)
  })

  it('keeps rAF alive for wall-clock shine effects', () => {
    expect(hasContinuousPausedEffectAnimation([arrow(true)])).toBe(true)
    expect(
      hasContinuousPausedEffectAnimation([
        {
          id: 'm',
          kind: 'manMark',
          defenderTrackId: 1,
          attackerTrackId: 2,
          ringStyle: 'rise-shadow',
        },
      ])
    ).toBe(true)
  })

  it('ignores animated effects outside the current presentation frame', () => {
    expect(
      hasContinuousPausedEffectAnimation([arrow(true)], new Set<string>())
    ).toBe(false)
  })

  it('only animates distance-enabled chain drafts', () => {
    expect(
      hasContinuousPausedDraftAnimation({
        hasDraft: true,
        selectedTool: 'linkedRings',
        linkedRingsShowDistance: false,
        formationAreaShowDistance: false,
      })
    ).toBe(false)
    expect(
      hasContinuousPausedDraftAnimation({
        hasDraft: true,
        selectedTool: 'formationArea',
        linkedRingsShowDistance: false,
        formationAreaShowDistance: true,
      })
    ).toBe(true)
  })
})
