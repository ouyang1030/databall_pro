import { describe, expect, it } from 'vitest'

import type { FrameIndex } from '@/lib/bindings'
import type { HoldSegment, VfxEffect } from '../types'
import {
  holdAtDisplayedFrame,
  holdSourceMsForDisplayedFrame,
  holdAtSourceMs,
  isEffectOnFrame,
  isEffectVisibleInPresentation,
  normalizeHolds,
  playbackToPres,
  presentationDurationMs,
  presToSource,
  sourceToPres,
} from './presentationTime'

const hold = (
  id: string,
  sourceMs: number,
  holdDurationMs: number
): HoldSegment => ({ id, sourceMs, holdDurationMs })

describe('normalizeHolds', () => {
  it('sorts by sourceMs ascending', () => {
    const out = normalizeHolds([hold('b', 5000, 1000), hold('a', 2000, 1000)])
    expect(out.map(h => h.id)).toEqual(['a', 'b'])
  })

  it('drops non-positive durations and non-finite times', () => {
    const out = normalizeHolds([
      hold('ok', 1000, 2000),
      hold('zero', 3000, 0),
      hold('neg', 4000, -5),
      hold('nan', Number.NaN, 1000),
      hold('negT', -10, 1000),
      hold('nanDur', 5000, Number.NaN),
    ])
    expect(out.map(h => h.id)).toEqual(['ok'])
  })

  it('drops holds past maxSourceMs when a bound is given', () => {
    const holds = [hold('in', 10_000, 1000), hold('past', 90_000, 1000)]
    expect(normalizeHolds(holds, 60_000).map(h => h.id)).toEqual(['in'])
    // Unbounded (default) keeps both.
    expect(normalizeHolds(holds).map(h => h.id)).toEqual(['in', 'past'])
  })
})

describe('presentationDurationMs', () => {
  it('is source duration with no holds', () => {
    expect(presentationDurationMs(60_000, [])).toBe(60_000)
  })

  it('adds each hold duration', () => {
    expect(
      presentationDurationMs(60_000, [
        hold('a', 10_000, 4_000),
        hold('b', 30_000, 2_000),
      ])
    ).toBe(66_000)
  })

  it('ignores holds beyond the clip end', () => {
    expect(presentationDurationMs(60_000, [hold('x', 90_000, 4_000)])).toBe(
      60_000
    )
  })

  it('ignores invalid holds instead of returning NaN', () => {
    // A stale NaN-duration row must not poison the total (P2-2 regression).
    expect(
      presentationDurationMs(60_000, [
        hold('good', 10_000, 4_000),
        hold('bad', 30_000, Number.NaN),
      ])
    ).toBe(64_000)
  })
})

// Duration and the (bounded) mapping share one "effective hold" set, so the
// overlay-sequence length and the frame mapping can never disagree about which
// holds count. Within the exported range [0, presentationDuration] an
// out-of-clip hold is invisible either way (it sits past the last sampled
// frame); passing the bound keeps the two sets literally identical so the
// invariant holds by construction rather than by luck.
describe('duration / mapping consistency (clip-end bound)', () => {
  const durMs = 60_000
  const holds = [hold('in', 20_000, 3_000), hold('past', 90_000, 5_000)]

  it('excludes the out-of-clip hold from the duration total', () => {
    expect(presentationDurationMs(durMs, holds)).toBe(63_000)
  })

  it('maps the last presentation frame back to the clip end, never beyond', () => {
    const end = presToSource(presentationDurationMs(durMs, holds), holds, durMs)
    expect(end.sourceMs).toBeCloseTo(durMs, 6)
    expect(end.holdId).toBeNull()
  })

  it('never activates the excluded hold across the whole exported range', () => {
    const presEnd = presentationDurationMs(durMs, holds)
    for (let presMs = 0; presMs <= presEnd; presMs += 500) {
      expect(presToSource(presMs, holds, durMs).holdId).not.toBe('past')
    }
  })
})

describe('presToSource / sourceToPres', () => {
  const holds = [hold('a', 10_000, 4_000), hold('b', 30_000, 2_000)]

  it('is identity before the first hold', () => {
    expect(presToSource(9_999, holds)).toEqual({
      sourceMs: 9_999,
      holdOffsetMs: null,
      holdId: null,
    })
    expect(sourceToPres(9_999, holds)).toBe(9_999)
  })

  it('freezes the source clock inside a hold', () => {
    expect(presToSource(10_000, holds)).toEqual({
      sourceMs: 10_000,
      holdOffsetMs: 0,
      holdId: 'a',
    })
    expect(presToSource(13_999, holds)).toEqual({
      sourceMs: 10_000,
      holdOffsetMs: 3_999,
      holdId: 'a',
    })
  })

  it('resumes 1:1 after a hold', () => {
    expect(presToSource(14_000, holds)).toEqual({
      sourceMs: 10_000,
      holdOffsetMs: null,
      holdId: null,
    })
    expect(presToSource(14_001, holds)).toEqual({
      sourceMs: 10_001,
      holdOffsetMs: null,
      holdId: null,
    })
  })

  it('accumulates inserted time across multiple holds', () => {
    // Source 30 000 shows first at pres 34 000 (after hold a's 4 000).
    expect(presToSource(34_000, holds)).toEqual({
      sourceMs: 30_000,
      holdOffsetMs: 0,
      holdId: 'b',
    })
    expect(presToSource(36_500, holds)).toEqual({
      sourceMs: 30_500,
      holdOffsetMs: null,
      holdId: null,
    })
    expect(sourceToPres(30_500, holds)).toBe(36_500)
  })

  it('sourceToPres maps a hold frame to the hold start', () => {
    expect(sourceToPres(10_000, holds)).toBe(10_000)
    expect(sourceToPres(30_000, holds)).toBe(34_000)
  })

  it('round-trips outside holds', () => {
    for (const src of [0, 5_000, 10_001, 29_999, 30_001, 59_000]) {
      const point = presToSource(sourceToPres(src, holds), holds)
      expect(point.sourceMs).toBe(src)
      expect(point.holdId).toBeNull()
    }
  })

  it('clamps negative presentation time to zero', () => {
    expect(presToSource(-5, holds).sourceMs).toBe(0)
    expect(sourceToPres(-5, holds)).toBe(0)
  })

  it('handles unsorted input', () => {
    const unsorted = [holds[1] as HoldSegment, holds[0] as HoldSegment]
    expect(presToSource(13_000, unsorted).holdId).toBe('a')
  })
})

describe('holdAtSourceMs', () => {
  const holds = [hold('a', 10_000, 4_000)]

  it('matches within the frame tolerance', () => {
    expect(holdAtSourceMs(holds, 10_000)?.id).toBe('a')
    expect(holdAtSourceMs(holds, 10_020)?.id).toBe('a')
    expect(holdAtSourceMs(holds, 10_100)).toBeNull()
  })
})

describe('holdAtDisplayedFrame', () => {
  const cfr25: FrameIndex = {
    fps: 25,
    count: 4,
    ptsMs: [0, 40, 80, 120],
  }

  it('matches a late raw time to the same 25 fps frame PTS', () => {
    const holds = [hold('frame-2', 80, 4_000)]

    expect(holdAtDisplayedFrame(holds, cfr25, 119)?.id).toBe('frame-2')
    expect(holdAtDisplayedFrame(holds, cfr25, 121)).toBeNull()
  })

  it('matches an early raw hold after the exact frame index arrives', () => {
    const holds = [hold('before-index', 119, 4_000)]

    expect(holdAtDisplayedFrame(holds, cfr25, 80)?.id).toBe('before-index')
    expect(holdSourceMsForDisplayedFrame(holds, cfr25, 80)).toBe(119)
  })

  it('handles a non-zero first PTS at video time zero', () => {
    const offsetIndex: FrameIndex = {
      fps: 25,
      count: 3,
      ptsMs: [80, 120, 160],
    }

    expect(
      holdAtDisplayedFrame([hold('first', 80, 4_000)], offsetIndex, 0)?.id
    ).toBe('first')
  })

  it('keeps the tolerant timestamp fallback before an index is ready', () => {
    expect(
      holdAtDisplayedFrame([hold('fallback', 1_000, 4_000)], null, 1_020)?.id
    ).toBe('fallback')
  })
})

describe('playbackToPres', () => {
  const holds = [hold('a', 80, 4_000), hold('b', 160, 2_000)]
  const cfr25: FrameIndex = {
    fps: 25,
    count: 6,
    ptsMs: [0, 40, 80, 120, 160, 200],
  }

  it('goes on from the end of a hold, not from its start', () => {
    const shown = [40, 80, 120, 160, 200]
    expect(shown.map(ms => playbackToPres(ms, holds, cfr25))).toEqual([
      40, 4_080, 4_120, 6_160, 6_200,
    ])
  })

  it('knows the frame of the hold by any time inside it', () => {
    expect(playbackToPres(79.999, holds, cfr25)).toBe(4_080)
    expect(playbackToPres(80.5, holds, null)).toBe(4_080)
  })
})

describe('isEffectVisibleInPresentation', () => {
  const base = {
    id: 'e1',
    kind: 'text',
    pos: [0.5, 0.5],
    text: 'x',
    color: '#fff',
    fontSize: 18,
  } as unknown as VfxEffect

  it('hold-only effect shows only during its hold', () => {
    const effect = { ...base, holdId: 'a' }
    expect(isEffectVisibleInPresentation(effect, 10_000, 'a')).toBe(true)
    expect(isEffectVisibleInPresentation(effect, 10_000, null)).toBe(false)
    expect(isEffectVisibleInPresentation(effect, 10_000, 'b')).toBe(false)
  })

  it('hold + afterwards effect also shows in its source window', () => {
    const effect = { ...base, holdId: 'a', startMs: 10_000, endMs: 15_000 }
    expect(isEffectVisibleInPresentation(effect, 10_000, 'a')).toBe(true)
    expect(isEffectVisibleInPresentation(effect, 12_000, null)).toBe(true)
    expect(isEffectVisibleInPresentation(effect, 15_001, null)).toBe(false)
  })

  it('plain windowed effect shows during an unrelated hold iff active at the frozen frame', () => {
    const effect = { ...base, startMs: 9_000, endMs: 11_000 }
    expect(isEffectVisibleInPresentation(effect, 10_000, 'a')).toBe(true)
    const outside = { ...base, startMs: 20_000, endMs: 25_000 }
    expect(isEffectVisibleInPresentation(outside, 10_000, 'a')).toBe(false)
  })

  it('unbounded plain effect is always visible', () => {
    expect(isEffectVisibleInPresentation(base, 0, null)).toBe(true)
    expect(isEffectVisibleInPresentation(base, 10_000, 'a')).toBe(true)
  })
})

describe('isEffectOnFrame', () => {
  it('counts a drawing that ends at the frame while the clock is past it', () => {
    const effect = { startMs: 1000, endMs: 2000 } as unknown as VfxEffect
    expect(isEffectOnFrame(effect, 2000, 2004, null)).toBe(true)
    expect(isEffectOnFrame(effect, 2040, 2044, null)).toBe(false)
  })

  it('counts a drawing that starts between the frame and the clock', () => {
    const effect = { startMs: 1003 } as unknown as VfxEffect
    expect(isEffectOnFrame(effect, 1000, 1004, null)).toBe(true)
    expect(isEffectOnFrame(effect, 960, 964, null)).toBe(false)
  })
})
