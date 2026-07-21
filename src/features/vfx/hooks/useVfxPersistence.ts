import { useEffect, useRef } from 'react'

import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import { useVfxStore } from '../store/vfxStore'
import type { HoldSegment, VfxEffect } from '../types'
import { diffEffects } from '../lib/effectsDiff'
import {
  parseEffect,
  parseHoldsPayload,
  serializeHoldsPayload,
} from '../lib/effectSchema'

/** Coalesce rapid updates (e.g. dragging Properties popover sliders). */
const UPDATE_DEBOUNCE_MS = 300

/**
 * Bridges the in-memory `vfxStore` with SQLite-backed persistence for the
 * currently open Telestration clip. Lifecycle:
 *
 *   1. On (projectPath, clipPath) change, the previous clip's effects are
 *      flushed out of the store and the new clip's rows are queried + parsed
 *      into the store via `setEffects`.
 *   2. A zustand subscription mirrors subsequent store changes back to
 *      SQLite:
 *      - **add**     → immediate `saveVfxEffect`
 *      - **update**  → debounced `saveVfxEffect` (UPSERT)
 *      - **delete**  → immediate `deleteVfxEffect`
 *      - **clearAll**→ single `clearVfxEffects` (one round-trip)
 *   3. The hook tracks an `initialLoadComplete` flag so the very first
 *      `setEffects(loaded)` call doesn't trigger a save loop.
 *   4. Network/DB failures log and toast-ish to logger only — the UI
 *      continues to work on the in-memory copy, so a transient SQLite
 *      lock can't lose the analyst's work mid-session.
 */
export function useVfxPersistence(
  projectPath: string | null,
  clipPath: string | null
) {
  const initialLoadCompleteRef = useRef(false)

  useEffect(() => {
    if (!projectPath || !clipPath) {
      initialLoadCompleteRef.current = false
      useVfxStore.getState().setEffects([])
      return
    }
    initialLoadCompleteRef.current = false
    let cancelled = false

    const load = async () => {
      try {
        const result = await commands.listVfxEffects(projectPath, clipPath)
        if (cancelled) return
        if (result.status !== 'ok') {
          logger.warn('[vfx] listVfxEffects failed', { error: result.error })
          useVfxStore.getState().setEffects([])
          return
        }
        const parsed: VfxEffect[] = []
        for (const row of result.data) {
          let raw: unknown
          try {
            raw = JSON.parse(row.payloadJson)
          } catch (err) {
            logger.warn('[vfx] invalid payload_json — skipping', {
              id: row.id,
              error: err,
            })
            continue
          }
          // Schema-validate before trusting the payload — a malformed row
          // (legacy schema drift, hand-edited DB, future cloud sync
          // round-trip) would otherwise land NaN coords on the canvas.
          const effect = parseEffect(raw)
          if (!effect) {
            logger.warn('[vfx] payload failed schema validation — skipping', {
              id: row.id,
              kind:
                typeof raw === 'object' &&
                raw !== null &&
                'kind' in raw &&
                typeof (raw as { kind?: unknown }).kind === 'string'
                  ? (raw as { kind: string }).kind
                  : '?',
            })
            continue
          }
          if (effect.id !== row.id) {
            logger.warn('[vfx] payload id mismatch — skipping', {
              rowId: row.id,
              payloadId: effect.id,
            })
            continue
          }
          parsed.push(effect)
        }

        // Freeze-frame holds live in a sibling per-clip blob. A missing row,
        // parse failure, or unknown payload version all degrade to "no
        // holds" — never fail the clip load over the holds payload.
        let holds: HoldSegment[] = []
        try {
          const holdsResult = await commands.loadVfxHolds(projectPath, clipPath)
          if (holdsResult.status === 'ok' && holdsResult.data) {
            holds = parseHoldsPayload(JSON.parse(holdsResult.data))
          } else if (holdsResult.status !== 'ok') {
            logger.warn('[vfx] loadVfxHolds failed', {
              error: holdsResult.error,
            })
          }
        } catch (err) {
          logger.warn('[vfx] holds payload invalid — ignoring', { error: err })
        }
        if (cancelled) return

        // An effect whose hold vanished (schema drift, hand-edited DB) would
        // be invisible forever — degrade it to a normal whole-clip effect.
        const holdIds = new Set(holds.map(h => h.id))
        const normalized = parsed.map(effect =>
          effect.holdId !== undefined && !holdIds.has(effect.holdId)
            ? { ...effect, holdId: undefined }
            : effect
        )

        useVfxStore.getState().setEffects(normalized)
        useVfxStore.getState().setHolds(holds)
      } catch (err) {
        logger.warn('[vfx] load threw', { error: err })
        if (!cancelled) useVfxStore.getState().setEffects([])
      } finally {
        if (!cancelled) initialLoadCompleteRef.current = true
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [projectPath, clipPath])

  useEffect(() => {
    if (!projectPath || !clipPath) return

    const updateTimers = new Map<string, ReturnType<typeof setTimeout>>()

    const flushUpdate = (effect: VfxEffect) => {
      void commands
        .saveVfxEffect(projectPath, clipPath, {
          id: effect.id,
          kind: effect.kind,
          payloadJson: JSON.stringify(effect),
        })
        .then(result => {
          if (result.status !== 'ok') {
            logger.warn('[vfx] save failed', {
              id: effect.id,
              error: result.error,
            })
          }
        })
        .catch(err =>
          logger.warn('[vfx] save threw', { id: effect.id, error: err })
        )
    }

    const cancelTimer = (id: string) => {
      const timer = updateTimers.get(id)
      if (timer) {
        clearTimeout(timer)
        updateTimers.delete(id)
      }
    }

    // Holds are saved whole (one small blob) — debounced because duration
    // edits can arrive per keystroke, deleted when the last hold goes.
    let holdsTimer: ReturnType<typeof setTimeout> | null = null
    const flushHolds = (holds: readonly HoldSegment[]) => {
      void commands
        .saveVfxHolds(
          projectPath,
          clipPath,
          holds.length > 0 ? serializeHoldsPayload(holds) : null
        )
        .then(result => {
          if (result.status !== 'ok') {
            logger.warn('[vfx] saveVfxHolds failed', { error: result.error })
          }
        })
        .catch(err => logger.warn('[vfx] saveVfxHolds threw', { error: err }))
    }

    const unsubscribe = useVfxStore.subscribe((state, prevState) => {
      if (!initialLoadCompleteRef.current) return

      if (state.holds !== prevState.holds) {
        if (holdsTimer) clearTimeout(holdsTimer)
        holdsTimer = setTimeout(() => {
          holdsTimer = null
          flushHolds(useVfxStore.getState().holds)
        }, UPDATE_DEBOUNCE_MS)
      }

      // diffEffects short-circuits on identity equality.
      const ops = diffEffects(prevState.effects, state.effects)
      if (ops.length === 0) return

      for (const op of ops) {
        switch (op.type) {
          case 'clear':
            updateTimers.forEach(clearTimeout)
            updateTimers.clear()
            void commands
              .clearVfxEffects(projectPath, clipPath)
              .then(result => {
                if (result.status !== 'ok') {
                  logger.warn('[vfx] clear failed', { error: result.error })
                }
              })
              .catch(err => logger.warn('[vfx] clear threw', { error: err }))
            break
          case 'add':
            // Immediate save so a fast app close can't lose new work.
            cancelTimer(op.effect.id)
            flushUpdate(op.effect)
            break
          case 'update':
            // Debounce: property-slider drags fire dozens of these per second.
            cancelTimer(op.effect.id)
            updateTimers.set(
              op.effect.id,
              setTimeout(() => {
                updateTimers.delete(op.effect.id)
                flushUpdate(op.effect)
              }, UPDATE_DEBOUNCE_MS)
            )
            break
          case 'delete':
            cancelTimer(op.id)
            void commands
              .deleteVfxEffect(projectPath, op.id)
              .then(result => {
                if (result.status !== 'ok') {
                  logger.warn('[vfx] delete failed', {
                    id: op.id,
                    error: result.error,
                  })
                }
              })
              .catch(err =>
                logger.warn('[vfx] delete threw', {
                  id: op.id,
                  error: err,
                })
              )
            break
        }
      }
    })

    return () => {
      unsubscribe()
      updateTimers.forEach(clearTimeout)
      updateTimers.clear()
      if (holdsTimer) {
        // Flush a pending holds write on unmount / clip switch so a fast
        // navigation can't drop the last edit.
        clearTimeout(holdsTimer)
        flushHolds(useVfxStore.getState().holds)
      }
    }
  }, [projectPath, clipPath])
}
