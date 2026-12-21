import { describe, expect, it } from 'vitest'
import type { Annotation } from '@/lib/bindings'
import { playlistOrder, playlistStep, playRange } from './clipPlaylist'

function annotation(
  id: string,
  startFrame: number,
  endFrame: number | null
): Annotation {
  return {
    id,
    projectId: 'project-1',
    category: 'Attacking',
    subcategory: null,
    label: id,
    startFrame,
    endFrame,
    coderId: 'user',
    schemeVersion: 'codewindow-1.0',
    notes: null,
    qualifiers: [],
    team: null,
    clipPath: null,
    createdAt: '',
    updatedAt: '',
  }
}

describe('clip playlist', () => {
  it('plays by start frame, then end frame, then id', () => {
    expect(
      playlistOrder([
        annotation('late', 900, 1200),
        annotation('b', 300, 420),
        annotation('a', 300, 420),
        annotation('short', 300, 310),
        annotation('point', 300, null),
      ])
    ).toEqual(['point', 'short', 'a', 'b', 'late'])
  })

  it('plays an annotation from its start frame to its end frame', () => {
    expect(playRange(annotation('a', 300, 420), null, 3000)).toEqual({
      start: 300,
      end: 420,
    })
  })

  it('plays 3 s either side of an annotation without an end frame', () => {
    // 25 fps from the frame index: frame 2500 is at 100.0 s.
    const index = { fps: 25, count: 0, ptsMs: [] }
    expect(playRange(annotation('a', 2500, null), index, 10000)).toEqual({
      start: 2425,
      end: 2575,
    })
    // An end frame no later than the start frame is a point as well.
    expect(playRange(annotation('a', 2500, 2500), index, 10000)).toEqual({
      start: 2425,
      end: 2575,
    })
  })

  it('keeps the range within the video', () => {
    expect(playRange(annotation('a', 30, null), null, 200)).toEqual({
      start: 0,
      end: 120,
    })
    expect(playRange(annotation('a', 190, null), null, 200)).toEqual({
      start: 100,
      end: 199,
    })
    expect(playRange(annotation('a', 150, 400), null, 200)).toEqual({
      start: 150,
      end: 199,
    })
    // An unknown length cuts nothing at the end.
    expect(playRange(annotation('a', 190, null), null, 0)).toEqual({
      start: 100,
      end: 280,
    })
  })

  it('goes on at the end, stays inside and ends when moved away', () => {
    const range = { start: 300, end: 420 }
    expect(playlistStep(range, 300, 30, true)).toBe('stay')
    expect(playlistStep(range, 419, 30, true)).toBe('stay')
    expect(playlistStep(range, 420, 30, true)).toBe('next')
    // Fast playback skips frames: a little past the end is still the end.
    expect(playlistStep(range, 445, 30, true)).toBe('next')
    expect(playlistStep(range, 451, 30, true)).toBe('end')
    expect(playlistStep(range, 269, 30, true)).toBe('end')
    // Stepping back a little before the start stays.
    expect(playlistStep(range, 280, 30, false)).toBe('stay')
  })

  it('does not leave the end of an annotation while paused', () => {
    expect(playlistStep({ start: 300, end: 420 }, 420, 30, false)).toBe('stay')
  })
})
