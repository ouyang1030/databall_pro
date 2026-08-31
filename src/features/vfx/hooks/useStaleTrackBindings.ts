import { useEffect, useRef } from 'react'

import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useVfxStore } from '../store/vfxStore'

/**
 * Report effects whose bound player no longer exists in this clip's AI
 * tracking data.
 *
 * A bound effect stores a bare ByteTrack id and nothing else. Re-tracking a
 * clip clears its rows and produces a fresh set of identities, so every id an
 * effect was holding is gone. The tracker now continues numbering above the
 * clip's previous high-water mark (`highest_ai_track_id`), which stops an old
 * id from being handed to a *different* player — but it necessarily leaves the
 * binding pointing at nothing.
 *
 * That is the safe failure and the right one, except for how it looks:
 * `feetOfTrack` returns null for a missing track, and the drawers hide an
 * effect on frames where its player is absent. A permanently dangling binding
 * is therefore pixel-for-pixel identical to a player who is merely occluded —
 * the effect just never appears, with nothing to distinguish "your binding is
 * stale, re-bind it" from "the tracker lost someone". This says which.
 *
 * Read-only by design: it never rewrites or drops a binding. Re-binding is a
 * judgement about which player was meant, and guessing it silently is how the
 * original defect felt from the outside.
 */
export function useStaleTrackBindings(
  projectId: string | null | undefined,
  videoId: string | null | undefined
): void {
  const effects = useVfxStore(state => state.effects)
  /** The last message this hook posted, so it only ever retracts its own. */
  const postedRef = useRef<string | null>(null)

  // The question is about the *set of bound ids*, not about the effects list,
  // which the store replaces on every edit — dragging one effect would
  // otherwise fire an IPC round-trip per pointer move. Sorted and de-duplicated
  // so the key is stable under reordering and under a second effect binding a
  // player that is already followed.
  const boundKey = [
    ...new Set(
      effects
        .map(effect => effect.trackId)
        .filter((id): id is number => id !== undefined)
    ),
  ]
    .sort((a, b) => a - b)
    .join(',')

  useEffect(() => {
    if (!projectId || !videoId || boundKey === '') return
    const bound = boundKey.split(',').map(Number)

    let cancelled = false
    void commands
      .loadAiTrackIdsForVideo(projectId, videoId)
      .then(result => {
        if (cancelled || result.status !== 'ok') return
        // No tracking data at all is not a stale binding — the clip has simply
        // not been tracked yet, and the AI Tracking panel already says so.
        if (result.data.length === 0) return

        const live = new Set(result.data)
        const stale = bound.filter(id => !live.has(id))
        if (stale.length === 0) {
          // Every binding resolves again — the user re-bound them. Retract the
          // notice, but only if it is still the one this hook posted: the slot
          // is shared with the tracking pipeline and the right panel, and
          // clearing someone else's message would hide a real failure.
          const store = useTrackingStore.getState()
          if (
            postedRef.current &&
            store.aiTracking.error === postedRef.current
          ) {
            store.setAITrackingNotice(null)
          }
          postedRef.current = null
          return
        }
        logger.warn(
          '[vfx] effects bound to track ids this clip no longer has',
          {
            videoId,
            stale,
          }
        )
        const message =
          `${stale.length} effect${stale.length === 1 ? '' : 's'} lost ` +
          `${stale.length === 1 ? 'its' : 'their'} player: this clip was ` +
          `re-tracked, which gives every player a new id. Re-bind ` +
          `${stale.length === 1 ? 'it' : 'them'} to keep the follow.`
        postedRef.current = message
        useTrackingStore.getState().setAITrackingNotice(message)
      })
      .catch((error: unknown) => {
        // Diagnostics only — never block the editor on this.
        logger.warn('[vfx] stale-binding check failed', { error })
      })
    return () => {
      cancelled = true
    }
  }, [projectId, videoId, boundKey])
}
