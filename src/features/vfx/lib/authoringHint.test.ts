import { describe, expect, it } from 'vitest'

import { shouldShowFinishAuthoringHint } from './authoringHint'

describe('shouldShowFinishAuthoringHint', () => {
  it.each([
    ['zone', 1, 0, false],
    ['linkedRings', 0, 1, false],
    ['formationArea', 0, 1, false],
    ['manMark', 0, 0, true],
  ] as const)(
    'shows after a %s selection starts',
    (tool, zone, chain, manMark) => {
      expect(shouldShowFinishAuthoringHint(tool, zone, chain, manMark)).toBe(
        true
      )
    }
  )

  it('stays hidden before the first selection', () => {
    expect(shouldShowFinishAuthoringHint('zone', 0, 0, false)).toBe(false)
    expect(shouldShowFinishAuthoringHint('linkedRings', 0, 0, false)).toBe(
      false
    )
    expect(shouldShowFinishAuthoringHint('manMark', 0, 0, false)).toBe(false)
  })

  it('does not show for auto-closing or single-gesture tools', () => {
    expect(shouldShowFinishAuthoringHint('visionCone', 0, 2, false)).toBe(false)
    expect(shouldShowFinishAuthoringHint('arrow', 0, 0, false)).toBe(false)
  })
})
