import { describe, expect, it } from 'vitest'

import {
  DEFAULT_TRACKED_PLAYER_RING_STYLE,
  isTrackedPlayerRingStyle,
  radarOrbitAngles,
  trackedPlayerRingMotionMs,
  trackedPlayerRingEntranceProgress,
} from './trackedPlayerRing'

describe('tracked player ring timing', () => {
  it('recognises only the two persisted styles', () => {
    expect(isTrackedPlayerRingStyle(DEFAULT_TRACKED_PLAYER_RING_STYLE)).toBe(
      true
    )
    expect(isTrackedPlayerRingStyle('radar-orbit')).toBe(true)
    expect(isTrackedPlayerRingStyle(undefined)).toBe(false)
    expect(isTrackedPlayerRingStyle('future-style')).toBe(false)
  })

  it('derives a static playback entrance from source time', () => {
    expect(
      trackedPlayerRingEntranceProgress({
        currentMs: 1450,
        startMs: 1000,
        tracked: false,
      })
    ).toBe(0.5)
  })

  it('uses wall time for a paused static entrance', () => {
    expect(
      trackedPlayerRingEntranceProgress({
        currentMs: 5000,
        startMs: 1000,
        tracked: false,
        revealElapsedMs: 225,
        paused: true,
      })
    ).toBe(0.25)
  })

  it('uses presentation time for a static entrance inside an exported hold', () => {
    expect(
      trackedPlayerRingEntranceProgress({
        currentMs: 5000,
        startMs: 5000,
        tracked: false,
        revealElapsedMs: 675,
        revealElapsedFromPresentation: true,
      })
    ).toBe(0.75)
  })

  it('derives a followed entrance from source time', () => {
    const progress = (currentMs: number) =>
      trackedPlayerRingEntranceProgress({
        currentMs,
        startMs: 1000,
        tracked: true,
        revealElapsedMs: 800,
        paused: true,
      })
    expect(progress(1000)).toBe(0)
    expect(progress(1450)).toBe(0.5)
    expect(progress(1900)).toBe(1)
    expect(progress(5000)).toBe(1)
  })

  it('lets an explicit schedule override source time for a followed ring', () => {
    expect(
      trackedPlayerRingEntranceProgress({
        currentMs: 6000,
        startMs: 5000,
        tracked: true,
        revealElapsedMs: 0,
        revealElapsedFromPresentation: true,
      })
    ).toBe(0)
    expect(
      trackedPlayerRingEntranceProgress({
        currentMs: 5000,
        startMs: 5000,
        tracked: true,
        revealElapsedMs: 900,
        revealElapsedFromPresentation: true,
      })
    ).toBe(1)
  })

  it('derives clockwise radar phases from elapsed source time', () => {
    expect(trackedPlayerRingMotionMs(2800, 1000, true)).toBe(1800)
    expect(trackedPlayerRingMotionMs(2800, 1000, false)).toBe(0)
    const angles = radarOrbitAngles(1800)
    expect(angles.core).toBeCloseTo(Math.PI * 2)
    expect(angles.rim).toBeCloseTo(Math.PI)
  })
})
