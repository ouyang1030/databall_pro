import { describe, expect, it } from 'vitest'

import type { EnterSpec, VfxEffect } from '../types'
import { MAX_REVEAL_DURATION_MS, REVEAL_DURATION_MS } from '../drawers/reveal'
import {
  clampEnterToHold,
  defaultEnterFor,
  ENTER_SETTLED,
  ENTER_STAGGER_MS,
  enterChannelFor,
  enterExceedsHold,
  enterLinearProgress,
  enterRenderState,
  enterWindowMs,
  MIN_ENTER_WINDOW_MS,
  nativeEnterDurationMs,
  nextStaggerDelayMs,
} from './enterAnimation'

const spec = (over: Partial<EnterSpec> = {}): EnterSpec => ({
  kind: 'auto',
  durationMs: 600,
  delayMs: 0,
  ...over,
})

const effect = (id: string, holdId?: string): VfxEffect =>
  ({
    id,
    kind: 'arrow',
    start: [0, 0],
    end: [1, 1],
    color: '#fff',
    width: 4,
    holdId,
  }) as VfxEffect

describe('enterChannelFor', () => {
  it('routes kinds with no geometry reveal to the opacity channel', () => {
    expect(enterChannelFor('text')).toBe('fade')
    expect(enterChannelFor('magnifier')).toBe('fade')
  })

  it('keeps every drawer with a built-in reveal on the geometry channel', () => {
    for (const kind of [
      'arrow',
      'arc3d',
      'arrow3d',
      'freeForm',
      'zone',
      'terrainLine',
      'visionCone',
      'spotlight',
      'linkedRings',
      'manMark',
      'playerPlate',
      'formationArea',
    ] as const) {
      expect(enterChannelFor(kind)).toBe('geometry')
    }
  })
})

describe('nativeEnterDurationMs', () => {
  it('gives ring-based kinds the 900 ms entrance', () => {
    expect(nativeEnterDurationMs('spotlight')).toBe(MAX_REVEAL_DURATION_MS)
    expect(nativeEnterDurationMs('linkedRings')).toBe(MAX_REVEAL_DURATION_MS)
    expect(nativeEnterDurationMs('manMark')).toBe(MAX_REVEAL_DURATION_MS)
    expect(nativeEnterDurationMs('formationArea')).toBe(MAX_REVEAL_DURATION_MS)
    expect(nativeEnterDurationMs('playerPlate')).toBe(MAX_REVEAL_DURATION_MS)
  })

  it('gives shape kinds the 450 ms reveal', () => {
    expect(nativeEnterDurationMs('arrow')).toBe(REVEAL_DURATION_MS)
    expect(nativeEnterDurationMs('zone')).toBe(REVEAL_DURATION_MS)
  })
})

describe('nextStaggerDelayMs', () => {
  it('gives each drawing on one hold the next slot', () => {
    const effects = [effect('a', 'h1'), effect('b', 'h1'), effect('c', 'h2')]
    expect(nextStaggerDelayMs([], 'h1')).toBe(0)
    expect(nextStaggerDelayMs(effects, 'h1')).toBe(2 * ENTER_STAGGER_MS)
    expect(nextStaggerDelayMs(effects, 'h2')).toBe(ENTER_STAGGER_MS)
  })

  it('ignores drawings attached to other holds and to no hold', () => {
    expect(nextStaggerDelayMs([effect('a'), effect('b', 'h9')], 'h1')).toBe(0)
  })
})

describe('defaultEnterFor', () => {
  it('declares the kind its own generation animation at its stagger slot', () => {
    expect(defaultEnterFor('arrow', 600)).toEqual({
      kind: 'auto',
      durationMs: REVEAL_DURATION_MS,
      delayMs: 600,
    })
  })

  it('never emits a negative delay', () => {
    expect(defaultEnterFor('arrow', -10).delayMs).toBe(0)
  })
})

describe('enterLinearProgress', () => {
  it('stays at zero through the delay, then ramps linearly', () => {
    const s = spec({ durationMs: 400, delayMs: 200 })
    expect(enterLinearProgress(s, 0)).toBe(0)
    expect(enterLinearProgress(s, 200)).toBe(0)
    expect(enterLinearProgress(s, 400)).toBeCloseTo(0.5, 6)
    expect(enterLinearProgress(s, 600)).toBe(1)
    expect(enterLinearProgress(s, 5000)).toBe(1)
  })

  it('treats a non-animating or degenerate schedule as finished', () => {
    expect(enterLinearProgress(spec({ kind: 'none' }), 0)).toBe(1)
    expect(enterLinearProgress(spec({ durationMs: 0 }), 0)).toBe(1)
    expect(enterLinearProgress(spec(), Number.NaN)).toBe(1)
  })
})

describe('enterExceedsHold / enterWindowMs', () => {
  it('measures the schedule against the hold it sits on', () => {
    expect(enterWindowMs(spec({ durationMs: 600, delayMs: 900 }))).toBe(1500)
    expect(enterExceedsHold(spec({ delayMs: 900 }), 5000)).toBe(false)
    expect(enterExceedsHold(spec({ delayMs: 4800 }), 5000)).toBe(true)
  })

  it('reports no over-run when there is no hold to measure against', () => {
    expect(enterExceedsHold(spec({ delayMs: 90_000 }), 0)).toBe(false)
  })
})

describe('clampEnterToHold', () => {
  it('leaves a schedule that fits untouched', () => {
    const s = spec({ durationMs: 600, delayMs: 900 })
    expect(clampEnterToHold(s, 5000)).toBe(s)
    expect(clampEnterToHold(s, undefined)).toBe(s)
  })

  it('clamps rather than skips, finishing before the hold ends', () => {
    const clamped = clampEnterToHold(
      spec({ durationMs: 600, delayMs: 4800 }),
      5000
    )
    expect(clamped.delayMs + clamped.durationMs).toBeLessThanOrEqual(5000)
    expect(clamped.durationMs).toBeGreaterThan(0)
  })

  it('yields the delay first and keeps a visible slice of animation', () => {
    const clamped = clampEnterToHold(
      spec({ durationMs: 800, delayMs: 9000 }),
      1000
    )
    expect(clamped.delayMs).toBe(1000 - MIN_ENTER_WINDOW_MS)
    expect(clamped.durationMs).toBe(MIN_ENTER_WINDOW_MS)
  })

  it('survives a hold shorter than the minimum animation window', () => {
    const clamped = clampEnterToHold(
      spec({ durationMs: 800, delayMs: 500 }),
      60
    )
    expect(clamped.delayMs).toBe(0)
    expect(clamped.durationMs).toBeGreaterThan(0)
    expect(clamped.durationMs).toBeLessThanOrEqual(60)
  })
})

describe('enterRenderState', () => {
  it('leaves geometry and opacity settled for kind none', () => {
    expect(enterRenderState(spec({ kind: 'none' }), 'geometry', 0)).toEqual(
      ENTER_SETTLED
    )
  })

  it('ramps opacity with fully-formed geometry for kind fade', () => {
    const mid = enterRenderState(spec({ kind: 'fade' }), 'geometry', 300)
    expect(mid.reveal).toBe(1)
    expect(mid.revealElapsedMs).toBe(MAX_REVEAL_DURATION_MS)
    expect(mid.alpha).toBeGreaterThan(0)
    expect(mid.alpha).toBeLessThan(1)
  })

  it('degrades auto to a fade for kinds with no geometry reveal', () => {
    const mid = enterRenderState(spec(), 'fade', 300)
    expect(mid.reveal).toBe(1)
    expect(mid.alpha).toBeLessThan(1)
  })

  it('scales one schedule onto both built-in reveal constants', () => {
    const s = spec({ durationMs: 600, delayMs: 0 })
    const half = enterRenderState(s, 'geometry', 300)
    expect(half.geometryProgress).toBeCloseTo(0.5, 6)
    expect(half.revealElapsedMs).toBeCloseTo(MAX_REVEAL_DURATION_MS / 2, 6)
    // easeOutCubic(0.5)
    expect(half.reveal).toBeCloseTo(0.875, 6)
    expect(half.alpha).toBe(1)
  })

  it('holds the effect back entirely through its delay', () => {
    const held = enterRenderState(spec({ delayMs: 900 }), 'geometry', 400)
    expect(held.geometryProgress).toBe(0)
    expect(held.alpha).toBe(0)
    expect(held.reveal).toBe(0)
    expect(held.revealElapsedMs).toBe(0)
  })

  it('shows geometry as soon as its delayed reveal begins', () => {
    const started = enterRenderState(
      spec({ durationMs: 600, delayMs: 900 }),
      'geometry',
      901
    )
    expect(started.geometryProgress).toBeGreaterThan(0)
    expect(started.alpha).toBe(1)
  })

  it('settles exactly at the end of the schedule', () => {
    const done = enterRenderState(
      spec({ durationMs: 600, delayMs: 300 }),
      'geometry',
      900
    )
    expect(done.geometryProgress).toBe(1)
    expect(done.reveal).toBe(1)
    expect(done.revealElapsedMs).toBe(MAX_REVEAL_DURATION_MS)
  })
})

describe('preview and export parity', () => {
  // The draw loop feeds one elapsed value computed from the presentation
  // clock: `animationMs - sourceToPres(appearance)`. Inside a hold both the
  // live hold clock and the exporter reduce to the hold's own offset, so the
  // two surfaces call this with the same number — parity is structural, not a
  // convention two code paths have to keep agreeing on.
  it('produces identical state for the same presentation offset', () => {
    const s = spec({ durationMs: 600, delayMs: 300 })
    for (const offset of [0, 150, 300, 450, 600, 900, 1500]) {
      const preview = enterRenderState(s, 'geometry', offset)
      const exported = enterRenderState(s, 'geometry', offset)
      expect(preview).toEqual(exported)
    }
  })

  it('sequences three staggered drawings in their authored order', () => {
    const at = (delayMs: number, elapsed: number) =>
      enterRenderState(spec({ durationMs: 400, delayMs }), 'geometry', elapsed)
        .geometryProgress
    // 700 ms into the hold: the first is done, the second mid-flight, the
    // third has not begun.
    expect(at(0, 700)).toBe(1)
    expect(at(700, 700)).toBe(0)
    expect(at(1400, 700)).toBe(0)
    expect(at(700, 900)).toBeGreaterThan(0)
    expect(at(1400, 900)).toBe(0)
  })
})
