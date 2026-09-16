import { useEffect } from 'react'
import {
  emitCodeWindowSnapshot,
  onCodeWindowRequest,
} from '@/lib/cross-window-sync'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { createCodeWindowAuthority } from '../utils/codeWindowAuthority'
import { logger } from '@/lib/logger'

export function useCodeWindowAuthority() {
  useEffect(() => {
    const authority = createCodeWindowAuthority(state => {
      void emitCodeWindowSnapshot(state).catch(error =>
        logger.error('Code Window sync failed', { error })
      )
    })
    const validate = () => useAnnotationRetagStore.getState().validate()
    const unsubscribe = [
      useAnnotationRetagStore.subscribe(() => authority.broadcast()),
      useAnnotationStore.subscribe(validate),
      useCodeWindowStore.subscribe(() => {
        validate()
        authority.broadcast()
      }),
      useProjectStore.subscribe((state, previous) => {
        if (
          state.currentProject?.projectDir !==
            previous.currentProject?.projectDir ||
          state.currentProject?.id !== previous.currentProject?.id
        ) {
          // IDs repeat across databases. Clear old clips before new data loads.
          useCodeWindowStore.getState().reset()
          useAnnotationStore.getState().clearAnnotations()
          useAnnotationRetagStore.setState({ lastSaved: null })
        }
        validate()
        authority.broadcast()
      }),
      useUIStore.subscribe((state, previous) => {
        if (
          (previous.codeWindowOpen &&
            !state.codeWindowOpen &&
            !state.codeWindowEmbedded) ||
          (previous.codeWindowEmbedded &&
            !state.codeWindowEmbedded &&
            !state.codeWindowOpen)
        )
          useAnnotationRetagStore.getState().cancel()
      }),
    ]
    let cancelled = false
    let unlisten: (() => void) | null = null
    void onCodeWindowRequest(request => {
      void authority
        .handle(request)
        .catch(error => logger.error('Code Window request failed', { error }))
    })
      .then(fn => {
        if (cancelled) fn()
        else {
          unlisten = fn
          authority.broadcast()
        }
      })
      .catch(error => logger.error('Code Window bridge unavailable', { error }))
    return () => {
      cancelled = true
      unlisten?.()
      unsubscribe.forEach(fn => fn())
      useAnnotationRetagStore.getState().cancel()
    }
  }, [])
}
