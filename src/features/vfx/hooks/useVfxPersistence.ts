import { useEffect, useRef } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { toast } from 'sonner'
import { ask } from '@tauri-apps/plugin-dialog'

import i18n from '@/i18n/config'
import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import { useVfxStore } from '@/shared/stores/vfxStore'
import type { HoldSegment, VfxEffect } from '../types'
import { diffEffects } from '../lib/effectsDiff'
import {
  parseEffect,
  parseEffectPayload,
  parseHoldsPayload,
  serializeEffectPayload,
  serializeHoldsPayload,
} from '../lib/effectSchema'
import { installCloseFlushGuard } from '../lib/closeFlushGuard'
import {
  clipWriteKey,
  enqueueClipWrite,
  waitForClipWrites,
  waitForPendingVfxWrites,
} from '../lib/pendingVfxWrites'

/** Coalesce rapid updates (e.g. dragging Properties popover sliders). */
const UPDATE_DEBOUNCE_MS = 300

/** A holds blob that says, readably, "no holds". */
function isEmptyHoldsPayload(raw: unknown): boolean {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    'holds' in raw &&
    Array.isArray((raw as { holds: unknown }).holds) &&
    (raw as { holds: unknown[] }).holds.length === 0
  )
}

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
 *      - **delete**  → immediate `deleteVfxEffect`, one per removed effect —
 *        emptying the list included, so rows the store never loaded (an
 *        unreadable payload) are never swept away with it
 *      Writes for one clip go through one queue shared by every instance of
 *      this hook, and a load waits for that queue (`pendingVfxWrites`).
 *   3. The hook tracks an `initialLoadComplete` flag so the very first
 *      `setEffects(loaded)` call doesn't trigger a save loop — and so a clip
 *      whose effects failed to load stays read-only. Its store is empty, not
 *      its database; writing from an empty store is how a failed load used
 *      to erase a clip.
 *   4. Holds are only written after they loaded. A failed holds load keeps
 *      the effects' `holdId`s and leaves the stored holds alone.
 *   5. Write failures stay retryable until confirmed or discarded, so
 *      a transient SQLite lock can't lose the analyst's work mid-session.
 */
export function useVfxPersistence(
  projectPath: string | null,
  clipPath: string | null
) {
  // Keep the latest intent per clip/item across clip switches. An older
  // request completing late cannot acknowledge a newer edit or deletion.
  const unconfirmed = useRef(
    new Map<string, { clip: string; retry: () => Promise<void> }>()
  )
  const initialLoadCompleteRef = useRef(false)
  /** False until this clip's holds loaded; holds are never written blind. */
  const holdsWritableRef = useRef(false)
  const flushPendingRef = useRef<() => Promise<void>>(async () => undefined)

  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | null = null
    void installCloseFlushGuard(
      getCurrentWindow(),
      async () => {
        await flushPendingRef.current()
        await waitForPendingVfxWrites()
        if (unconfirmed.current.size === 0) return
        const discard = await ask(
          i18n.t('telestration.vfx.persistence.discard'),
          {
            kind: 'warning',
            okLabel: i18n.t('telestration.vfx.persistence.discardAction'),
            cancelLabel: i18n.t('common.cancel'),
          }
        )
        if (!discard) throw new Error('Unsaved drawings or holds')
        unconfirmed.current.clear()
        toast.dismiss('vfx-unsaved')
      },
      error => logger.warn('[vfx] close flush failed', { error })
    )
      .then(dispose => {
        if (cancelled) dispose()
        else unlisten = dispose
      })
      .catch(error =>
        logger.warn('[vfx] close flush guard registration failed', { error })
      )
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    if (!projectPath || !clipPath) {
      initialLoadCompleteRef.current = false
      holdsWritableRef.current = false
      useVfxStore.getState().setEffects([])
      return
    }
    initialLoadCompleteRef.current = false
    holdsWritableRef.current = false
    let cancelled = false

    const load = async () => {
      let loaded = false
      try {
        // Edits to this clip may still be queued from the instance that was
        // showing it a moment ago; read what they leave behind, not before.
        const key = clipWriteKey(projectPath, clipPath)
        await waitForClipWrites(key)
        if (cancelled) return
        const outstanding = () =>
          [...unconfirmed.current.values()].filter(item => item.clip === key)
        if (outstanding().length) {
          await Promise.all(outstanding().map(item => item.retry()))
          if (outstanding().length)
            throw new Error('Pending writes could not be restored')
        }
        if (cancelled) return
        const result = await commands.listVfxEffects(projectPath, clipPath)
        if (cancelled) return
        if (result.status !== 'ok') {
          logger.warn('[vfx] listVfxEffects failed', { error: result.error })
          useVfxStore.getState().setEffects([])
          toast.error(i18n.t('telestration.vfx.persistence.loadFailed'))
          return
        }
        const parsed: VfxEffect[] = []
        const seenIds = new Set<string>()
        let unreadable = 0
        for (const row of result.data) {
          let raw: unknown
          try {
            raw = JSON.parse(row.payloadJson)
          } catch (err) {
            logger.warn('[vfx] invalid payload_json — skipping', {
              id: row.id,
              error: err,
            })
            unreadable += 1
            continue
          }
          // Schema-validate before trusting the payload — a malformed row
          // (legacy schema drift, hand-edited DB, future cloud sync
          // round-trip) would otherwise land NaN coords on the canvas.
          const effect = parseEffectPayload(raw)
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
            unreadable += 1
            continue
          }
          if (effect.id !== row.id) {
            logger.warn('[vfx] payload id mismatch — skipping', {
              rowId: row.id,
              payloadId: effect.id,
            })
            continue
          }
          if (effect.kind !== row.kind) {
            logger.warn('[vfx] payload kind mismatch — skipping', {
              id: row.id,
              rowKind: row.kind,
              payloadKind: effect.kind,
            })
            continue
          }
          if (seenIds.has(effect.id)) {
            logger.warn('[vfx] duplicate effect id — skipping', {
              id: effect.id,
            })
            continue
          }
          seenIds.add(effect.id)
          parsed.push(effect)
        }
        if (unreadable > 0) {
          // Left in the database as they are: a later build may read them.
          toast.warning(
            i18n.t('telestration.vfx.persistence.unreadable', {
              count: unreadable,
            })
          )
        }

        // Freeze-frame holds live in a sibling per-clip blob. No row means
        // no holds. A failed read, or a blob this build cannot parse, means
        // we do not know the holds — so they are neither shown nor written.
        let holds: HoldSegment[] = []
        let holdsKnown = false
        try {
          const holdsResult = await commands.loadVfxHolds(projectPath, clipPath)
          if (holdsResult.status !== 'ok') {
            logger.warn('[vfx] loadVfxHolds failed', {
              error: holdsResult.error,
            })
          } else if (!holdsResult.data) {
            holdsKnown = true
          } else {
            const raw: unknown = JSON.parse(holdsResult.data)
            holds = parseHoldsPayload(raw)
            // `parseHoldsPayload` answers [] both for "no holds" and for a
            // blob it cannot read; only the former is safe to overwrite.
            holdsKnown =
              holds.length > 0 || isEmptyHoldsPayload(raw) || raw === null
            if (!holdsKnown) {
              logger.warn('[vfx] holds payload unreadable — left as stored')
            }
          }
        } catch (err) {
          logger.warn('[vfx] holds payload invalid — left as stored', {
            error: err,
          })
        }
        if (cancelled) return
        if (!holdsKnown) {
          toast.warning(i18n.t('telestration.vfx.persistence.holdsLoadFailed'))
        }

        // An effect whose hold vanished (schema drift, hand-edited DB) would
        // be invisible forever — degrade it to a normal whole-clip effect.
        // Only when the holds are known: with the holds unread, every
        // `holdId` would look orphaned, and the next save would strip them.
        const holdIds = new Set(holds.map(h => h.id))
        const normalized = holdsKnown
          ? parsed.map(effect =>
              effect.holdId !== undefined && !holdIds.has(effect.holdId)
                ? { ...effect, holdId: undefined }
                : effect
            )
          : parsed

        useVfxStore.getState().setEffects(normalized)
        useVfxStore.getState().setHolds(holds)
        holdsWritableRef.current = holdsKnown
        loaded = true
      } catch (err) {
        logger.warn('[vfx] load threw', { error: err })
        if (!cancelled) {
          useVfxStore.getState().setEffects([])
          toast.error(i18n.t('telestration.vfx.persistence.loadFailed'))
        }
      } finally {
        // A clip that did not load stays read-only: its store is empty, not
        // its database.
        if (!cancelled) initialLoadCompleteRef.current = loaded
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
    const pendingUpdates = new Map<string, VfxEffect>()

    const clipKey = clipWriteKey(projectPath, clipPath)
    const enqueueWrite = (
      item: string,
      operation: () => ReturnType<typeof commands.saveVfxEffect>
    ) => {
      const key = JSON.stringify([clipKey, item])
      const retry = () =>
        enqueueClipWrite(clipKey, async () => {
          try {
            const result = await operation()
            if (result.status === 'error') throw result.error
            if (unconfirmed.current.get(key)?.retry === retry)
              unconfirmed.current.delete(key)
            if (unconfirmed.current.size === 0) toast.dismiss('vfx-unsaved')
          } catch (error) {
            logger.warn('[vfx] write failed', { item, clipPath, error })
            if (unconfirmed.current.get(key)?.retry !== retry) return
            toast.error(i18n.t('telestration.vfx.persistence.saveFailed'), {
              id: 'vfx-unsaved',
              duration: Infinity,
              action: {
                label: i18n.t('about.retry'),
                onClick: () => {
                  for (const change of unconfirmed.current.values())
                    void change.retry()
                },
              },
            })
          }
        })
      unconfirmed.current.set(key, { clip: clipKey, retry })
      return retry()
    }

    const flushUpdate = (effect: VfxEffect) =>
      enqueueWrite(`effect:${effect.id}`, () => {
        if (!parseEffect(effect)) throw new Error('Invalid effect payload')
        return commands.saveVfxEffect(projectPath, clipPath, {
          id: effect.id,
          kind: effect.kind,
          payloadJson: serializeEffectPayload(effect),
        })
      })

    const cancelTimer = (id: string) => {
      const timer = updateTimers.get(id)
      if (timer) {
        clearTimeout(timer)
        updateTimers.delete(id)
      }
      pendingUpdates.delete(id)
    }

    // Holds are saved whole (one small blob) — debounced because duration
    // edits can arrive per keystroke, deleted when the last hold goes.
    let holdsTimer: ReturnType<typeof setTimeout> | null = null
    const flushHolds = (holds: readonly HoldSegment[]) => {
      if (!holdsWritableRef.current) {
        logger.warn('[vfx] holds not loaded for this clip — not saving them')
        return Promise.resolve()
      }
      return enqueueWrite('holds', () =>
        commands.saveVfxHolds(
          projectPath,
          clipPath,
          holds.length > 0 ? serializeHoldsPayload(holds) : null
        )
      )
    }

    const flushPending = async () => {
      updateTimers.forEach(clearTimeout)
      updateTimers.clear()
      const dirtyEffects = [...pendingUpdates.values()]
      pendingUpdates.clear()
      const writes = dirtyEffects.map(flushUpdate)
      if (holdsTimer) {
        clearTimeout(holdsTimer)
        holdsTimer = null
        writes.push(flushHolds(useVfxStore.getState().holds))
      }
      await Promise.allSettled(writes)
      await waitForClipWrites(clipKey)
    }
    flushPendingRef.current = flushPending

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
          case 'add':
            // Immediate save so a fast app close can't lose new work.
            cancelTimer(op.effect.id)
            flushUpdate(op.effect)
            break
          case 'update':
            // Debounce: property-slider drags fire dozens of these per second.
            cancelTimer(op.effect.id)
            pendingUpdates.set(op.effect.id, op.effect)
            updateTimers.set(
              op.effect.id,
              setTimeout(() => {
                updateTimers.delete(op.effect.id)
                const pending = pendingUpdates.get(op.effect.id)
                pendingUpdates.delete(op.effect.id)
                if (pending) flushUpdate(pending)
              }, UPDATE_DEBOUNCE_MS)
            )
            break
          case 'delete':
            cancelTimer(op.id)
            void enqueueWrite(`effect:${op.id}`, () =>
              commands.deleteVfxEffect(projectPath, clipPath, op.id)
            )
            break
        }
      }
    })

    return () => {
      unsubscribe()
      // Unlike a normal debounce cancellation, clip changes and unmounts are
      // persistence boundaries: flush the latest value for every dirty effect
      // against the OLD clip before this subscription is discarded.
      void flushPending()
      if (flushPendingRef.current === flushPending) {
        flushPendingRef.current = () => waitForClipWrites(clipKey)
      }
    }
  }, [projectPath, clipPath])
}
