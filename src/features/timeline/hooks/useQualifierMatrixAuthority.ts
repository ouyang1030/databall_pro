import { useEffect } from 'react'
import { emitMatrixSnapshot, onMatrixRequest } from '@/lib/cross-window-sync'
import { watchMatrixWindow } from '@/lib/matrix-window'
import { logger } from '@/lib/logger'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { useClipPlaylistStore } from '../stores/clipPlaylistStore'
import { useQualifierMatrixStore } from '../stores/qualifierMatrixStore'
import { createQualifierMatrixAuthority } from '../utils/qualifierMatrixAuthority'

const watch = () => {
  void watchMatrixWindow().catch(error =>
    logger.warn('Matrix window lookup failed', { error })
  )
}

/**
 * Keeps the Matrix window in step with the main window: mounted once in the
 * main window, which computes everything the Matrix window shows.
 */
export function useQualifierMatrixAuthority() {
  useEffect(() => {
    const authority = createQualifierMatrixAuthority({
      publish: snapshot => {
        void emitMatrixSnapshot(snapshot).catch(error =>
          logger.error('Matrix window sync failed', { error })
        )
      },
      watchWindow: watch,
    })
    const broadcast = () => authority.broadcast()
    const unsubscribe = [
      useQualifierMatrixStore.subscribe(broadcast),
      useClipPlaylistStore.subscribe(broadcast),
      useUIStore.subscribe(broadcast),
      useCodeWindowStore.subscribe(broadcast),
      useAnnotationRetagStore.subscribe(broadcast),
      // Only whether a video is there: the playhead moves every frame.
      usePlaybackStore.subscribe((state, previous) => {
        if (state.isVideoLoaded !== previous.isVideoLoaded) broadcast()
      }),
    ]
    let cancelled = false
    let unlisten: (() => void) | null = null
    void onMatrixRequest(request => authority.handle(request))
      .then(fn => {
        if (cancelled) fn()
        else unlisten = fn
      })
      .catch(error =>
        logger.error('Matrix window bridge unavailable', { error })
      )
    // A Matrix window opened before the main window reloaded.
    void watchMatrixWindow()
      .then(open => {
        if (open && !cancelled) authority.broadcast(true)
      })
      .catch(error => logger.warn('Matrix window lookup failed', { error }))
    return () => {
      cancelled = true
      unlisten?.()
      unsubscribe.forEach(fn => fn())
    }
  }, [])
}
