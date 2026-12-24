import { describe, expect, it } from 'vitest'

import {
  burnInDefaultOutputName,
  burnInFps,
  getBurnInFrameCount,
  wholeFramesMs,
} from './burnInExport'

describe('getBurnInFrameCount', () => {
  it('rounds presentation duration up to a complete frame stream', () => {
    expect(getBurnInFrameCount(1, 25)).toBe(25)
    expect(getBurnInFrameCount(1.01, 25)).toBe(26)
    expect(getBurnInFrameCount(0.001, 25)).toBe(1)
    expect(getBurnInFrameCount(18.2 + 1e-6, 25)).toBe(455)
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

describe('burnInFps', () => {
  it('keeps the rate of the clip', () => {
    for (const quality of ['fast', 'balanced', 'highQuality'] as const) {
      expect(burnInFps(quality, 25)).toBe(25)
      expect(burnInFps(quality, 30)).toBe(30)
      expect(burnInFps(quality, 24.32)).toBe(24.32)
    }
    expect(burnInFps('balanced', 50)).toBe(50)
    expect(burnInFps('highQuality', 60)).toBe(60)
  })

  it('takes the rounded NTSC rates for what they are', () => {
    expect(burnInFps('balanced', 29.97)).toBeCloseTo(30000 / 1001, 9)
    expect(burnInFps('balanced', 23.98)).toBeCloseTo(24000 / 1001, 9)
    expect(burnInFps('balanced', 59.94)).toBeCloseTo(60000 / 1001, 9)
  })

  it('leaves out every second picture of a faster clip', () => {
    expect(burnInFps('fast', 50)).toBe(25)
    expect(burnInFps('fast', 59.94)).toBeCloseTo(30000 / 1001, 9)
    expect(burnInFps('highQuality', 120)).toBe(60)
    expect(burnInFps('fast', 120)).toBe(30)
  })

  it('falls back to 25 while the clip has not been read', () => {
    expect(burnInFps('balanced', undefined)).toBe(25)
    expect(burnInFps('balanced', 0)).toBe(25)
  })
})

describe('wholeFramesMs', () => {
  it('rounds a freeze to whole pictures', () => {
    expect(wholeFramesMs(1500, 25)).toBe(1520)
    expect(wholeFramesMs(3000, 25)).toBe(3000)
    expect(wholeFramesMs(500, 30000 / 1001)).toBeCloseTo(500.5, 9)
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
