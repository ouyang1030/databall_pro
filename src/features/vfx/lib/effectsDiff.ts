import type { VfxEffect } from '../types'

/**
 * One side-effect to dispatch against the persistence layer.
 *
 *  - `add`    — a brand-new effect that's never been persisted; the
 *               hook flushes immediately so a fast app close doesn't
 *               lose it.
 *  - `update` — an existing effect mutated in place; the hook debounces
 *               these because a slider drag fires dozens per second.
 *  - `delete` — an effect that disappeared from the next list.
 */
export type EffectDiffOp =
  | { type: 'add'; effect: VfxEffect }
  | { type: 'update'; effect: VfxEffect }
  | { type: 'delete'; id: string }

/**
 * Pure diff between two consecutive `effects` arrays from the store.
 *
 * Pulled out of `useVfxPersistence` so the branching logic can be
 * exercised in unit tests without spinning up Zustand, Tauri commands,
 * timers, or React. The hook stays responsible for I/O (debounce
 * timers + command dispatch); this function only decides *what* to do.
 *
 * Reference-equal effects in both lists are treated as untouched
 * (Zustand's `setState` shares object identity when nothing changed),
 * so a re-render that doesn't actually mutate any effect produces an
 * empty op list.
 */
export function diffEffects(
  prev: readonly VfxEffect[],
  next: readonly VfxEffect[]
): EffectDiffOp[] {
  // Identity short-circuit — Zustand reuses the same array reference
  // when an action didn't mutate `effects`, so this is free in the
  // common case.
  if (prev === next) return []

  // An emptied list is N deletes, not a whole-clip clear. A clip can hold rows
  // the store never saw — a payload the schema could not read, or one from a
  // version this build does not know — and a bulk `DELETE … WHERE clip_path`
  // erased those along with the ones the user removed. Only effects the user
  // can see can be deleted.
  const prevMap = new Map(prev.map(e => [e.id, e]))
  const nextMap = new Map(next.map(e => [e.id, e]))
  const ops: EffectDiffOp[] = []

  for (const [id, effect] of nextMap) {
    const prior = prevMap.get(id)
    if (!prior) {
      ops.push({ type: 'add', effect })
    } else if (prior !== effect) {
      ops.push({ type: 'update', effect })
    }
  }

  for (const id of prevMap.keys()) {
    if (!nextMap.has(id)) {
      ops.push({ type: 'delete', id })
    }
  }

  return ops
}
