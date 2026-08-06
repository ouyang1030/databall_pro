import { describe, expect, it } from 'vitest'

import {
  BURN_IN_QUALITY_SETTINGS,
  burnInDefaultOutputName,
  getBurnInFrameCount,
} from './burnInExport'

describe('getBurnInFrameCount', () => {
  it('rounds presentation duration up to a complete frame stream', () => {
    expect(getBurnInFrameCount(1, 25)).toBe(25)
    expect(getBurnInFrameCount(1.01, 25)).toBe(26)
    expect(getBurnInFrameCount(0.001, 25)).toBe(1)
  })

  it('rejects invalid duration or fps metadata', () => {
    expect(getBurnInFrameCount(0, 25)).toBe(0)
    expect(getBurnInFrameCount(10, 0)).toBe(0)
    expect(getBurnInFrameCount(Number.NaN, 25)).toBe(0)
    expect(getBurnInFrameCount(10, Number.NaN)).toBe(0)
    expect(getBurnInFrameCount(Number.POSITIVE_INFINITY, 25)).toBe(0)
    expect(getBurnInFrameCount(10, Number.POSITIVE_INFINITY)).toBe(0)
  })
})

describe('BURN_IN_QUALITY_SETTINGS', () => {
  it('exposes positive frame rates for every UI preset', () => {
    expect(BURN_IN_QUALITY_SETTINGS).toEqual({
      fast: { fps: 15 },
      balanced: { fps: 25 },
      highQuality: { fps: 30 },
    })
  })
})

describe('burnInDefaultOutputName', () => {
  it('brands the suggested MP4 name with the databallpro suffix', () => {
    expect(burnInDefaultOutputName('match-1.mp4')).toBe(
      'match-1_databallpro.mp4'
    )
    expect(burnInDefaultOutputName('match.final.mov')).toBe(
      'match.final_databallpro.mp4'
    )
  })

  it('falls back to a usable clip name', () => {
    expect(burnInDefaultOutputName('')).toBe('clip_databallpro.mp4')
  })
})
