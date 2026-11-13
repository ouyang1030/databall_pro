import { describe, expect, it } from 'vitest'
import { moveSnap, resizeSnap } from './playheadSnap'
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

describe('moveSnap', () => {
  // 30 fps at 30 px/s: one frame is one CSS px, and frame N sits at N px.
  const move = {
    originalStart: 100,
    originalEnd: 200 as number | null,
    delta: 0,
    frameIndex: { fps: 30, count: 900, ptsMs: [] } as FrameIndex | null,
    zoomLevel: 30,
    knownFrames: 900,
    targetFrame: 260 as number | null,
    snapEdge: null as 'start' | 'end' | null,
    bypass: false,
  }
  const px = (pixels: number) => pixels / 30

  it.each([
    ['start edge', 260, 156, { startFrame: 260, endFrame: 360 }],
    ['end edge', 260, 56, { startFrame: 160, endFrame: 260 }],
    ['start edge moving left', 60, -44, { startFrame: 60, endFrame: 160 }],
    ['end edge moving left', 150, -54, { startFrame: 50, endFrame: 150 }],
  ] as const)(
    'snaps the %s and keeps the frame span',
    (_, target, travel, range) => {
      const result = moveSnap({
        ...move,
        targetFrame: target,
        delta: px(travel),
      })
      expect(result).toMatchObject(range)
      expect(result.snapEdge).toBe(
        range.startFrame === target ? 'start' : 'end'
      )
    }
  )

  it('snaps a point annotation and keeps its end open', () => {
    expect(
      moveSnap({ ...move, originalEnd: null, targetFrame: 160, delta: px(56) })
    ).toEqual({ startFrame: 160, endFrame: null, snapEdge: 'start' })
  })

  it('holds a snapped edge through the release tolerance', () => {
    const at = (travel: number, snapEdge: 'start' | null) =>
      moveSnap({ ...move, delta: px(travel), snapEdge }).snapEdge
    expect(at(152, null)).toBe('start') // 8 px
    expect(at(150, null)).toBeNull() // 10 px
    expect(at(150, 'start')).toBe('start')
    expect(at(147.9, 'start')).toBeNull() // 12.1 px
  })

  it('prefers the nearer edge, the start edge on ties, and the held edge', () => {
    const narrow = { ...move, originalEnd: 104 }
    // Start 3 px away, end 1 px away.
    expect(
      moveSnap({ ...narrow, targetFrame: 110, delta: px(7) })
    ).toMatchObject({ startFrame: 106, endFrame: 110, snapEdge: 'end' })
    // Both 2 px away.
    expect(moveSnap({ ...narrow, targetFrame: 102 })).toMatchObject({
      startFrame: 102,
      endFrame: 106,
      snapEdge: 'start',
    })
    // Start 10 px away and held; end 6 px away.
    const held = { ...narrow, targetFrame: 120, delta: px(10) }
    expect(moveSnap({ ...held, snapEdge: 'start' })).toMatchObject({
      startFrame: 120,
      snapEdge: 'start',
    })
    expect(moveSnap(held)).toMatchObject({ startFrame: 116, snapEdge: 'end' })
  })

  it('falls back to ordinary movement under Alt or without a target', () => {
    for (const input of [
      { ...move, bypass: true },
      { ...move, targetFrame: null },
    ]) {
      expect(moveSnap({ ...input, delta: px(156.5) })).toEqual({
        startFrame: 256,
        endFrame: 356,
        snapEdge: null,
      })
    }
  })

  it('keeps the duration when pressed against frame 0', () => {
    expect(moveSnap({ ...move, targetFrame: null, delta: px(-150) })).toEqual({
      startFrame: 0,
      endFrame: 100,
      snapEdge: null,
    })
  })

  it('does not snap an edge whose range would leave the video', () => {
    // End at 50 would start at -50.
    expect(
      moveSnap({ ...move, targetFrame: 50, delta: px(-148) })
    ).toMatchObject({ startFrame: 0, endFrame: 100, snapEdge: null })
    // Start at 250 would end at 350, past 300 known frames.
    expect(
      moveSnap({ ...move, knownFrames: 300, targetFrame: 250, delta: px(148) })
    ).toMatchObject({ startFrame: 248, endFrame: 348, snapEdge: null })
    // Ending exactly on the boundary is allowed.
    expect(
      moveSnap({ ...move, knownFrames: 300, targetFrame: 200, delta: px(98) })
    ).toMatchObject({ startFrame: 200, endFrame: 300, snapEdge: 'start' })
  })

  it.each([25, 30, 60])('lands on exact frames at %s fps', fps => {
    const frameIndex = { fps, count: 2000, ptsMs: [] }
    for (let target = 0; target < 1500; target += 37) {
      // The start edge lands 3 px past the target, at 100 px/s.
      const delta = (target - 100) / fps + 0.03
      expect(
        moveSnap({
          ...move,
          frameIndex,
          zoomLevel: 100,
          targetFrame: target,
          delta,
          knownFrames: 2000,
        })
      ).toMatchObject({ startFrame: target, endFrame: target + 100 })
    }
  })

  it.each([25, 29.97, 30, 60])(
    'keeps the frame span of an ordinary move at %s fps',
    fps => {
      const frameIndex = { fps, count: 5000, ptsMs: [] }
      for (let start = 0; start < 400; start += 7) {
        for (const span of [1, 50, 137]) {
          for (let to = 0; to < 900; to += 13) {
            // Travel that lands the start exactly on frame `to`'s time, where
            // flooring each edge separately used to drop a frame.
            const { startFrame, endFrame } = moveSnap({
              ...move,
              frameIndex,
              originalStart: start,
              originalEnd: start + span,
              delta: to / fps - start / fps,
              targetFrame: null,
            })
            expect(endFrame! - startFrame).toBe(span)
          }
        }
      }
    }
  )

  it('keeps the frame span on variable-rate video', () => {
    // Frames 4–7 are 10 ms apart; frame 8 is 330 ms after frame 7.
    const frameIndex = {
      fps: 25,
      count: 9,
      ptsMs: [0, 40, 100, 300, 340, 350, 360, 370, 700],
    }
    const vfr = {
      ...move,
      frameIndex,
      zoomLevel: 200,
      knownFrames: 9,
      originalStart: 1,
      originalEnd: 3,
      targetFrame: 4,
      delta: 0.3,
    }
    expect(moveSnap(vfr)).toEqual({
      startFrame: 4,
      endFrame: 6,
      snapEdge: 'start',
    })
    // So does ordinary movement, though its end time lands on frame 7.
    expect(moveSnap({ ...vfr, bypass: true })).toMatchObject({
      startFrame: 4,
      endFrame: 6,
    })
  })
})
