import { describe, expect, it } from 'vitest'

import type { TimerEffect } from '../types'
import { presToSource } from './presentationTime'
import {
  formatTimerMs,
  isTimerRunning,
  timerElapsedAt,
  toggleTimerAt,
} from './timerTime'

const timer = (segments: TimerEffect['segments'] = []): TimerEffect => ({
  id: 'timer',
  kind: 'timer',
  pos: [0.5, 0.5],
  color: '#fff',
  fontSize: 28,
  segments,
})

describe('timer source-time recording', () => {
  it('starts, pauses and resumes with ordered source-time segments', () => {
    const started = timer(toggleTimerAt(timer(), 1_000))
    expect(started.segments).toEqual([{ startMs: 1_000 }])
    expect(isTimerRunning(started)).toBe(true)

    const paused = timer(toggleTimerAt(started, 4_500))
    expect(paused.segments).toEqual([{ startMs: 1_000, endMs: 4_500 }])
    expect(isTimerRunning(paused)).toBe(false)

    const resumed = timer(toggleTimerAt(paused, 7_000))
    expect(resumed.segments).toEqual([
      { startMs: 1_000, endMs: 4_500 },
      { startMs: 7_000 },
    ])
    expect(timerElapsedAt(resumed, 8_250)).toBe(4_750)
  })

  it('does not count presentation-only freeze time', () => {
    const running = timer([{ startMs: 4_000 }])
    const holds = [{ id: 'freeze', sourceMs: 5_000, holdDurationMs: 3_000 }]
    const earlyHoldSource = presToSource(5_250, holds).sourceMs
    const lateHoldSource = presToSource(7_750, holds).sourceMs

    expect(earlyHoldSource).toBe(5_000)
    expect(lateHoldSource).toBe(5_000)
    expect(timerElapsedAt(running, earlyHoldSource)).toBe(1_000)
    expect(timerElapsedAt(running, lateHoldSource)).toBe(1_000)
    expect(timerElapsedAt(running, presToSource(8_500, holds).sourceMs)).toBe(
      1_500
    )
  })

  it('formats elapsed seconds with hundredths and no minute field', () => {
    expect(formatTimerMs(0)).toBe('00:00')
    expect(formatTimerMs(999)).toBe('00:99')
    expect(formatTimerMs(1_000)).toBe('01:00')
    expect(formatTimerMs(62_349)).toBe('62:34')
  })
})
