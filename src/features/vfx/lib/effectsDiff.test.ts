import { describe, expect, it } from 'vitest'

import { diffEffects } from './effectsDiff'
import type { ArrowEffect, VfxEffect } from '../types'

function arrow(id: string, color = '#fff'): ArrowEffect {
  return {
    id,
    kind: 'arrow',
    start: [0, 0],
    end: [1, 1],
    color,
    width: 3,
  }
}

describe('diffEffects', () => {
  it('returns [] when prev and next are the same reference', () => {
    const list: VfxEffect[] = [arrow('a')]
    expect(diffEffects(list, list)).toEqual([])
  })

  it('returns [] when both arrays are empty', () => {
    expect(diffEffects([], [])).toEqual([])
  })

  it('empties a list with one delete per effect, never a whole-clip clear', () => {
    // A bulk clear also erased rows the store never loaded — unreadable or
    // newer payloads the user could not see.
    expect(diffEffects([arrow('a'), arrow('b')], [])).toEqual([
      { type: 'delete', id: 'a' },
      { type: 'delete', id: 'b' },
    ])
  })

  it('treats an `add` as a separate op per new effect', () => {
    const a = arrow('a')
    const b = arrow('b')
    expect(diffEffects([], [a, b])).toEqual([
      { type: 'add', effect: a },
      { type: 'add', effect: b },
    ])
  })

  it('detects updates as object-identity changes (immutable store)', () => {
    const before = arrow('a', '#aaa')
    const after = arrow('a', '#bbb') // same id, different object identity
    const ops = diffEffects([before], [after])
    expect(ops).toEqual([{ type: 'update', effect: after }])
  })

  it('ignores effects that retained identity across the transition', () => {
    const a = arrow('a')
    const b = arrow('b')
    expect(diffEffects([a, b], [a, b])).toEqual([])
  })

  it('emits delete ops for ids present in prev but not next', () => {
    const a = arrow('a')
    const b = arrow('b')
    expect(diffEffects([a, b], [a])).toEqual([{ type: 'delete', id: 'b' }])
  })

  it('combines adds, updates, and deletes in one diff', () => {
    const aOld = arrow('a', '#000')
    const aNew = arrow('a', '#fff') // updated
    const b = arrow('b') // deleted
    const c = arrow('c') // added
    const ops = diffEffects([aOld, b], [aNew, c])
    expect(ops).toContainEqual({ type: 'update', effect: aNew })
    expect(ops).toContainEqual({ type: 'add', effect: c })
    expect(ops).toContainEqual({ type: 'delete', id: 'b' })
    expect(ops).toHaveLength(3)
  })

  it('emits nothing when going from 0 → 0', () => {
    expect(diffEffects([], [])).toEqual([])
  })

  it('emits adds for the first save after initial empty', () => {
    expect(diffEffects([], [arrow('a')])).toEqual([
      { type: 'add', effect: arrow('a') },
    ])
  })

  it('order of ops is stable: adds/updates first (in next-list order), then deletes', () => {
    // Documents the iteration order the hook relies on. If this changes,
    // a debounced timer for an in-flight update could fire after a
    // subsequent delete and resurrect a row.
    const a = arrow('a')
    const b = arrow('b')
    const c = arrow('c')
    const ops = diffEffects([a, b], [a, c])
    expect(ops[0]).toEqual({ type: 'add', effect: c })
    expect(ops[1]).toEqual({ type: 'delete', id: 'b' })
  })
})
