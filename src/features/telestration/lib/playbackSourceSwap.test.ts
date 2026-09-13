import { describe, expect, it } from 'vitest'

import {
  canSwapNow,
  captureResumeState,
  resumeSeekTarget,
} from './playbackSourceSwap'

const media = (over: Partial<HTMLVideoElement> = {}): HTMLVideoElement =>
  ({
    currentTime: 0,
    paused: true,
    ended: false,
    seeking: false,
    readyState: 4,
    playbackRate: 1,
    ...over,
  }) as HTMLVideoElement

describe('captureResumeState', () => {
  it('records where the analyst was and whether it was running', () => {
    expect(
      captureResumeState(
        media({ currentTime: 42.5, paused: false, playbackRate: 0.5 })
      )
    ).toEqual({ timeSec: 42.5, playing: true, rate: 0.5 })
  })

  it('treats a finished clip as not playing', () => {
    expect(
      captureResumeState(media({ paused: false, ended: true })).playing
    ).toBe(false)
  })

  it('falls back to sane values for an unreadable element', () => {
    expect(
      captureResumeState(media({ currentTime: Number.NaN, playbackRate: 0 }))
    ).toEqual({ timeSec: 0, playing: false, rate: 1 })
  })
})

describe('canSwapNow', () => {
  it('allows a swap on a paused, settled element', () => {
    expect(canSwapNow(media())).toBe(true)
  })

  it('refuses while playing — a reload would leave a visible gap', () => {
    expect(canSwapNow(media({ paused: false }))).toBe(false)
  })

  it('refuses mid-seek, when the position is still in flux', () => {
    expect(canSwapNow(media({ seeking: true }))).toBe(false)
  })

  it('refuses before the element has any metadata to resume from', () => {
    expect(canSwapNow(media({ readyState: 0 }))).toBe(false)
  })
})

describe('resumeSeekTarget', () => {
  const resume = { timeSec: 30, playing: false, rate: 1 }

  it('lands on the captured position when the new source is long enough', () => {
    expect(resumeSeekTarget(resume, 60)).toBe(30)
  })

  it('clamps to the new duration rather than silently snapping to zero', () => {
    expect(resumeSeekTarget(resume, 12)).toBe(12)
  })

  it('keeps the captured position when the duration is unknown', () => {
    expect(resumeSeekTarget(resume, Number.NaN)).toBe(30)
    expect(resumeSeekTarget(resume, 0)).toBe(30)
  })

  it('never seeks before the start', () => {
    expect(resumeSeekTarget({ ...resume, timeSec: -5 }, 60)).toBe(0)
  })
})
