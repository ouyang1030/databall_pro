import { describe, expect, it } from 'vitest'
import { resizeSnap } from './resizeSnap'
import type { FrameIndex } from '@/lib/bindings'

const input = {
  rawTime: 5,
  frameIndex: { fps: 30, count: 300, ptsMs: [] },
  zoomLevel: 100,
  minFrame: 1,
  maxFrame: Infinity,
  targetFrame: 150,
  wasSnapped: false,
  bypass: false,
}

describe('resizeSnap', () => {
  it.each([
    [8, false, true],
    [-8, false, true],
    [8.1, false, false],
    [10, false, false],
    [10, true, true],
    [-12, true, true],
    [12, true, true],
    [12.1, true, false],
  ])(
    'distance %s px, previously snapped %s → %s',
    (distance, wasSnapped, snapped) => {
      const result = resizeSnap({
        ...input,
        rawTime: (500 + distance) / 100,
        wasSnapped,
      })
      expect(result.snapped).toBe(snapped)
      if (snapped) expect(result.frame).toBe(150)
    }
  )

  it.each([5, 20, 200])(
    'uses the same pixel tolerance at %s px/s',
    zoomLevel => {
      expect(
        resizeSnap({ ...input, zoomLevel, rawTime: 5 + 7 / zoomLevel })
      ).toEqual({ frame: 150, snapped: true })
      expect(
        resizeSnap({ ...input, zoomLevel, rawTime: 5 + 9 / zoomLevel }).snapped
      ).toBe(false)
    }
  )

  it.each([25, 30, 60])('keeps exact ordinals at %s fps', fps => {
    expect(
      resizeSnap({
        ...input,
        frameIndex: { fps, count: 1000, ptsMs: [] },
        rawTime: 150 / fps + 0.04,
      })
    ).toEqual({ frame: 150, snapped: true })
  })

  it('bypasses an existing snap while retaining integer frame quantization', () => {
    expect(
      resizeSnap({ ...input, rawTime: 5.1, wasSnapped: true, bypass: true })
    ).toEqual({ frame: 153, snapped: false })
  })

  it.each([
    { minFrame: 101, maxFrame: Infinity, targetFrame: 100, rawTime: 3 },
    { minFrame: 0, maxFrame: 199, targetFrame: 200, rawTime: 8 },
  ])('rejects targets beyond the fixed endpoint', bounds => {
    const result = resizeSnap({ ...input, ...bounds })
    expect(result.snapped).toBe(false)
    expect(result.frame).toBe(bounds.minFrame === 101 ? 101 : 199)
  })

  it('clamps negative times to frame zero', () => {
    expect(
      resizeSnap({ ...input, minFrame: 0, rawTime: -2, targetFrame: null })
    ).toEqual({ frame: 0, snapped: false })
  })

  it('uses PTS rather than average fps and does not quantize before measuring', () => {
    const frameIndex: FrameIndex = {
      fps: 25,
      count: 4,
      ptsMs: [0, 40, 100, 300],
    }
    // The unquantized edge is 7 px from frame 3, while frameOfTime is still 2.
    expect(
      resizeSnap({
        ...input,
        frameIndex,
        targetFrame: 3,
        rawTime: 0.265,
        zoomLevel: 200,
      })
    ).toEqual({ frame: 3, snapped: true })
    // A long VFR frame must not make the entire frame interval a snap zone.
    expect(
      resizeSnap({
        ...input,
        frameIndex,
        targetFrame: 2,
        rawTime: 0.25,
        zoomLevel: 200,
      }).snapped
    ).toBe(false)
  })

  it('snaps to first and last indexed frames without adding a frame', () => {
    const frameIndex = { fps: 25, count: 4, ptsMs: [0, 40, 100, 300] }
    for (const [targetFrame, rawTime] of [
      [0, 0.02],
      [3, 0.32],
    ]) {
      expect(
        resizeSnap({
          ...input,
          frameIndex,
          minFrame: 0,
          targetFrame: targetFrame!,
          rawTime: rawTime!,
        })
      ).toEqual({ frame: targetFrame, snapped: true })
    }
  })

  it('retains the existing fallback without a frame index', () => {
    expect(resizeSnap({ ...input, frameIndex: null, rawTime: 5.05 })).toEqual({
      frame: 150,
      snapped: true,
    })
  })
})
