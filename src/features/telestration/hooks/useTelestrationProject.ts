import { useEffect, useRef, useState } from 'react'
import { useAsyncListener } from '@/hooks/useAsyncListener'
import {
  onMatchInputsChanged,
  type MatchInputsChange,
} from '@/lib/cross-window-sync'
import { logger } from '@/lib/logger'
import { commands } from '@/lib/tauri-bindings'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'

// Open only after registration, so a change cannot fall between the two.
// A failed subscription must still allow the editor to open.
async function subscribe(handler: (change: MatchInputsChange | null) => void) {
  try {
    return await onMatchInputsChanged(handler)
  } finally {
    handler(null)
  }
}

export function useTelestrationProject(projectDir: string | null) {
  const [listening, setListening] = useState(false)
  const [projectId, setProjectId] = useState<string | null>(null)
  const pending = useRef<Extract<MatchInputsChange, { kind: 'clock' }> | null>(
    null
  )
  const [inputs, setInputs] = useState(() => ({
    epoch: 0,
    controller: new AbortController(),
  }))

  useAsyncListener(
    subscribe,
    change => {
      if (!change) return setListening(true)
      if (change.projectDir !== projectDir) return
      const store = useProjectStore.getState()
      const project = store.currentProject
      if (!project || project.projectDir !== projectDir) {
        if (change.kind === 'clock') pending.current = change
        return
      }
      if (change.projectId !== project.id) return
      if (change.kind === 'clock') {
        const { syncOffsetMs, driftRate } = change
        if (
          project.syncOffsetMs === syncOffsetMs &&
          project.driftRate === driftRate
        )
          return
        store.setCurrentProject({ ...project, syncOffsetMs, driftRate })
        useTrackingStore.setState({
          syncOffset: syncOffsetMs / 1000,
          driftRate,
        })
      }
      inputs.controller.abort()
      setInputs(previous => ({
        epoch: previous.epoch + 1,
        controller: new AbortController(),
      }))
    },
    { enabled: !!projectDir, label: 'player match inputs' }
  )

  useEffect(() => {
    if (!projectDir || !listening) return
    let cancelled = false
    const open = async () => {
      const store = useProjectStore.getState()
      if (store.currentProject?.projectDir === projectDir) {
        setProjectId(store.currentProject.id)
        return
      }
      const result = await commands.openProject(projectDir)
      if (cancelled) return
      if (result.status === 'error') throw new Error(result.error.message)
      const clock = pending.current
      pending.current = null
      const project = result.data
      if (
        clock?.projectId === project.id &&
        clock.projectDir === project.projectDir
      ) {
        project.syncOffsetMs = clock.syncOffsetMs
        project.driftRate = clock.driftRate
      }
      store.setCurrentProject(project)
      const tracking = useTrackingStore.getState()
      tracking.reset()
      tracking.initFromProject(project)
      await tracking.loadTrackingData()
      if (!cancelled) setProjectId(project.id)
    }
    void open().catch(error =>
      logger.warn('[telestration] could not open project', { error })
    )
    return () => {
      cancelled = true
    }
  }, [projectDir, listening])
  return {
    projectId,
    matchEpoch: inputs.epoch,
    matchSignal: inputs.controller.signal,
  }
}

/** An export using plates must never mix two clocks or datasets. */
export function guardPlateExport(
  signal: AbortSignal,
  controller: AbortController,
  notify: () => void
) {
  const cancel = () => {
    controller.abort()
    notify()
  }
  if (signal.aborted) cancel()
  else
    signal.addEventListener('abort', cancel, {
      once: true,
      signal: controller.signal,
    })
  return () => signal.removeEventListener('abort', cancel)
}
