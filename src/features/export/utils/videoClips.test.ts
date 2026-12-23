import { describe, expect, it } from 'vitest'
import type { Annotation, FrameIndex } from '@/lib/bindings'
import { mockAnnotation } from '@/test/mocks'
import { clipOf, mergeOverlaps, totalSeconds } from './videoClips'

const at25: FrameIndex = { fps: 25, count: 0, ptsMs: [] }
const padding = { before: 3, after: 3 }
const annotation = (
  startFrame: number,
  endFrame: number | null,
  coderId = 'me'
): Annotation => ({ ...mockAnnotation, startFrame, endFrame, coderId })
const range = (...args: Parameters<typeof clipOf>) => {
  const clip = clipOf(...args)
  return clip && [clip.start, clip.end]
}

describe('clipOf', () => {
  it('cuts an interval at its frames, without the padding', () => {
    expect(range(annotation(50, 100), at25, 60, padding)).toEqual([2, 4])
  })

  it('cuts around a moment, also one that ends at or before its start', () => {
    const moment = [7, 13]
    expect(range(annotation(250, null, 'FIFA'), at25, 60, padding)).toEqual(
      moment
    )
    expect(range(annotation(250, 250), at25, 60, padding)).toEqual(moment)
    expect(range(annotation(250, 100), at25, 60, padding)).toEqual(moment)
    // Never ended: its end is unknown, its start is not.
    expect(range(annotation(250, null), at25, 60, padding)).toEqual(moment)
    expect(
      range(annotation(250, 250), at25, 60, { before: 0, after: 5 })
    ).toEqual([10, 15])
  })

  it('stays within the video', () => {
    expect(range(annotation(25, 25), at25, 60, padding)).toEqual([0, 4])
    expect(range(annotation(1475, 1475), at25, 60, padding)).toEqual([56, 60])
    expect(range(annotation(1475, 2000), at25, 60, padding)).toEqual([59, 60])
    expect(clipOf(annotation(1500, 1600), at25, 60, padding)).toBeNull()
  })

  it('reads a variable frame rate from the index', () => {
    const index = { fps: 25, count: 4, ptsMs: [0, 40, 2000, 2040] }
    expect(range(annotation(1, 2), index, 3, padding)).toEqual([0.04, 2])
  })
})

describe('mergeOverlaps', () => {
  const clip = (id: string, start: number, end: number) => ({
    start,
    end,
    annotations: [{ ...mockAnnotation, id }],
  })

  it('joins what overlaps or touches, by time, and leaves gaps', () => {
    const clips = [
      clip('late', 30, 40),
      clip('b', 101, 107),
      clip('a', 97, 103),
      clip('touches', 40, 45),
      clip('inside', 31, 32),
      clip('gap', 46, 47),
    ]
    const before = structuredClone(clips)
    const merged = mergeOverlaps(clips)
    expect(
      merged.map(({ start, end, annotations }) => [
        start,
        end,
        annotations.map(a => a.id).join(),
      ])
    ).toEqual([
      [30, 45, 'late,inside,touches'],
      [46, 47, 'gap'],
      [97, 107, 'a,b'],
    ])
    // The preview shows either: merging must not change what it is given.
    expect(clips).toEqual(before)
    expect(totalSeconds(clips) - totalSeconds(merged)).toBe(3)
  })
})
