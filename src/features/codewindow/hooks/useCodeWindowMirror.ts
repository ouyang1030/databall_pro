import { useEffect } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import {
  emitCodeWindowRequest,
  onCodeWindowSnapshot,
  type CodeWindowAction,
} from '@/lib/cross-window-sync'
import { useCodeWindowBridgeStore } from '@/shared/stores/codeWindowBridgeStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { logger } from '@/lib/logger'

// A reopened native window must not inherit requests from its previous instance.
const clientId = crypto.randomUUID()

export function requestCodeWindow(action: CodeWindowAction): Promise<void> {
  const bridge = useCodeWindowBridgeStore.getState()
  if (!bridge.ready && !['snapshot', 'ready', 'closed'].includes(action.kind))
    return Promise.resolve()
  const snapshot = bridge.snapshot
  return emitCodeWindowRequest({
    id: crypto.randomUUID(),
    clientId,
    sourceWindow: 'code-window',
    authorityId: snapshot?.authorityId ?? null,
    revision: snapshot?.revision ?? -1,
    sessionId: snapshot?.session?.id ?? null,
    projectId: useProjectStore.getState().currentProject?.id ?? null,
    ...action,
  }).catch(error => {
    useCodeWindowBridgeStore.setState({ ready: false })
    logger.error('Code Window request unavailable', { error })
  })
}

export function useCodeWindowMirror(embedded: boolean) {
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
        if (useCodeWindowBridgeStore.getState().receive(snapshot, clientId)) {
          lastSnapshotAt = Date.now()
          if (!snapshot.connected || snapshot.clientId !== clientId)
            requestCodeWindow({ kind: 'ready' })
        }
      })
    )
    register(
      getCurrentWindow().onCloseRequested(async () => {
        cancelled = true
        await requestCodeWindow({ kind: 'closed' })
      })
    )
    const unsubscribe = useProjectStore.subscribe((state, previous) => {
      if (
        state.currentProject?.id === previous.currentProject?.id &&
        state.currentProject?.projectDir === previous.currentProject?.projectDir
      )
        return
      useCodeWindowBridgeStore.getState().reset()
      requestCodeWindow({ kind: 'snapshot' })
    })
    requestCodeWindow({ kind: 'snapshot' })
    const retry = setInterval(() => {
      if (cancelled) return
      if (Date.now() - lastSnapshotAt > 5000)
        useCodeWindowBridgeStore.setState({ ready: false })
      requestCodeWindow({ kind: 'snapshot' })
    }, 2000)
    return () => {
      cancelled = true
      cleanup.forEach(fn => fn())
      unsubscribe()
      clearInterval(retry)
    }
  }, [embedded])
}
