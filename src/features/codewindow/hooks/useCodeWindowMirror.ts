import { useEffect } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import {
  emitCodeWindowRequest,
  onCodeWindowSnapshot,
  onCodeWindowResult,
  type CodeWindowAction,
} from '@/lib/cross-window-sync'
import { useCodeWindowBridgeStore } from '@/shared/stores/codeWindowBridgeStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useAsyncListener } from '@/hooks/useAsyncListener'
import { showButtonFeedback } from '../utils/buttonFeedback'
import { logger } from '@/lib/logger'

// A reopened native window must not inherit requests from its previous instance.
const clientId = crypto.randomUUID()
const pending = new Set<string>()

export function requestCodeWindow(action: CodeWindowAction): Promise<void> {
  const bridge = useCodeWindowBridgeStore.getState()
  if (!bridge.ready && !['snapshot', 'ready', 'closed'].includes(action.kind))
    return Promise.resolve()
  const snapshot = bridge.snapshot
  const id = crypto.randomUUID()
  if (action.kind === 'tag') {
    pending.add(id)
    // Bound lost replies in the same way as the authority's replay history.
    if (pending.size > 500)
      pending.delete(pending.values().next().value as string)
  }
  return emitCodeWindowRequest({
    id,
    clientId,
    sourceWindow: 'code-window',
    authorityId: snapshot?.authorityId ?? null,
    revision: snapshot?.revision ?? -1,
    sessionId: snapshot?.session?.id ?? null,
    projectId: useProjectStore.getState().currentProject?.id ?? null,
    ...action,
  }).catch(error => {
    pending.clear()
    useCodeWindowBridgeStore.setState({ ready: false })
    logger.error('Code Window request unavailable', { error })
  })
}

export function useCodeWindowMirror(embedded: boolean) {
  useAsyncListener(
    onCodeWindowResult,
    result => {
      const { snapshot, ready } = useCodeWindowBridgeStore.getState()
      if (
        !ready ||
        result.clientId !== clientId ||
        result.authorityId !== snapshot?.authorityId ||
        result.projectId !== snapshot.projectId ||
        !pending.delete(result.requestId)
      )
        return
      if (result.feedback) showButtonFeedback(result.feedback)
    },
    { enabled: !embedded, label: 'Code Window button results' }
  )

  useEffect(() => {
    if (embedded) return
    useCodeWindowBridgeStore.getState().reset()
    let cancelled = false
    let lastSnapshotAt = Date.now()
    const cleanup: (() => void)[] = []
    const register = (promise: Promise<() => void>) => {
      void promise
        .then(fn => {
          if (cancelled) fn()
          else cleanup.push(fn)
        })
        .catch(error =>
          logger.error('Code Window mirror unavailable', { error })
        )
    }
    register(
      onCodeWindowSnapshot(snapshot => {
        if (cancelled) return
        const project = useProjectStore.getState().currentProject
        if (
          snapshot.projectId !== (project?.id ?? null) ||
          snapshot.projectDir !== (project?.projectDir ?? null)
        )
          return
        const bridge = useCodeWindowBridgeStore.getState()
        if (bridge.receive(snapshot, clientId)) {
          if (
            !snapshot.connected ||
            snapshot.clientId !== clientId ||
            snapshot.authorityId !== bridge.snapshot?.authorityId
          )
            pending.clear()
          lastSnapshotAt = Date.now()
          if (!snapshot.connected || snapshot.clientId !== clientId)
            requestCodeWindow({ kind: 'ready' })
        }
      })
    )
    register(
      getCurrentWindow().onCloseRequested(async () => {
        cancelled = true
        pending.clear()
        await requestCodeWindow({ kind: 'closed' })
      })
    )
    const unsubscribe = useProjectStore.subscribe((state, previous) => {
      if (
        state.currentProject?.id === previous.currentProject?.id &&
        state.currentProject?.projectDir === previous.currentProject?.projectDir
      )
        return
      pending.clear()
      useCodeWindowBridgeStore.getState().reset()
      requestCodeWindow({ kind: 'snapshot' })
    })
    requestCodeWindow({ kind: 'snapshot' })
    const retry = setInterval(() => {
      if (cancelled) return
      if (Date.now() - lastSnapshotAt > 5000) {
        pending.clear()
        useCodeWindowBridgeStore.setState({ ready: false })
      }
      requestCodeWindow({ kind: 'snapshot' })
    }, 2000)
    return () => {
      cancelled = true
      pending.clear()
      cleanup.forEach(fn => fn())
      unsubscribe()
      clearInterval(retry)
    }
  }, [embedded])
}
