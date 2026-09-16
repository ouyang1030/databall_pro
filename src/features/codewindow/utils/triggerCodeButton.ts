import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { useCodeWindowBridgeStore } from '@/shared/stores/codeWindowBridgeStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { codeButtonTag } from '@/features/annotation/utils/annotationTag'
import { emitAnnotationChanged } from '@/lib/cross-window-sync'
import { logger } from '@/lib/logger'

let recordingQueue = Promise.resolve()

/** Main window only. Choose before ever reading or changing recording pending. */
export function triggerCodeButton(buttonId: string): Promise<void> {
  const retag = useAnnotationRetagStore.getState()
  if (retag.session) {
    retag.chooseTag(buttonId)
    return Promise.resolve()
  }
  const project = useProjectStore.getState().currentProject
  const projectEpoch = useProjectStore.getState().projectEpoch
  const inProject = () => {
    const current = useProjectStore.getState()
    return (
      current.projectEpoch === projectEpoch &&
      current.currentProject?.id === project?.id &&
      current.currentProject?.projectDir === project?.projectDir
    )
  }
  const code = useCodeWindowStore.getState()
  const button = code.layout?.buttons.find(b => b.id === buttonId)
  const tag = button && codeButtonTag(button)
  if (!project || !tag || code.isEditMode) return Promise.resolve()
  const currentFrame = usePlaybackStore.getState().currentFrame
  useCodeWindowBridgeStore.getState().startWrite()
  recordingQueue = recordingQueue
    .then(async () => {
      if (
        !inProject() ||
        useAnnotationRetagStore.getState().session ||
        useCodeWindowStore.getState().isEditMode
      )
        return
      const store = useAnnotationStore.getState()
      const pending = useCodeWindowStore.getState()
      const pendingAnnotation = store.annotations.find(
        a => a.id === pending.pendingAnnotationId
      )
      if (pendingAnnotation?.endFrame === null) {
        const closed = await store.updateAnnotation(
          project.projectDir,
          {
            id: pendingAnnotation.id,
            projectId: project.id,
            startFrame: null,
            endFrame: currentFrame,
            label: null,
            notes: null,
          },
          pending.pendingButtonId !== buttonId
        )
        if (!inProject()) return
        if (!closed) throw new Error('Pending annotation could not be closed')
        pending.clearPending()
        emitAnnotationChanged({
          projectDir: project.projectDir,
          projectId: project.id,
        })
        if (pending.pendingButtonId === buttonId) return
      } else if (pending.pendingAnnotationId) pending.clearPending()
      const id = crypto.randomUUID()
      const created = await store.addAnnotation(
        project.projectDir,
        {
          id,
          projectId: project.id,
          startFrame: currentFrame,
          endFrame: null,
          ...tag,
          coderId: 'user',
          schemeVersion: 'codewindow-1.0',
          notes: null,
          tags: null,
        },
        false,
        true
      )
      if (!inProject()) return
      if (!created) throw new Error('Annotation was not created')
      useCodeWindowStore.getState().setPending(buttonId, id)
      emitAnnotationChanged({
        projectDir: project.projectDir,
        projectId: project.id,
      })
    })
    .catch(error => logger.error('Code window annotation failed', { error }))
    .finally(() => {
      useCodeWindowBridgeStore.getState().endWrite()
    })
  return recordingQueue
}
