import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { useCodeWindowBridgeStore } from '@/shared/stores/codeWindowBridgeStore'
import {
  captureProjectGuard,
  useProjectStore,
} from '@/shared/stores/projectStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { codeButtonTag } from '@/features/annotation/utils/annotationTag'
import { emitAnnotationChanged } from '@/lib/cross-window-sync'
import { logger } from '@/lib/logger'
import type { Annotation } from '@/lib/bindings'

/**
 * What a trigger did to the recording: the annotation it started or ended,
 * `'failed'` when saving it failed, `null` when there was nothing to record
 * (a retag choice, edit mode, a project that changed meanwhile).
 */
export type RecordingOutcome =
  | { kind: 'started' | 'ended'; annotation: Annotation }
  | 'failed'
  | null

let recordingQueue: Promise<unknown> = Promise.resolve()

/**
 * Main window only, and the one recording toggle for clicks and shortcuts
 * alike. Choose before ever reading or changing recording pending.
 */
export function triggerCodeButton(buttonId: string): Promise<RecordingOutcome> {
  const retag = useAnnotationRetagStore.getState()
  if (retag.session) {
    retag.chooseTag(buttonId)
    return Promise.resolve(null)
  }
  const project = useProjectStore.getState().currentProject
  const inProject = captureProjectGuard()
  const code = useCodeWindowStore.getState()
  const button = code.layout?.buttons.find(b => b.id === buttonId)
  const tag = button && codeButtonTag(button)
  if (!project || !tag || code.isEditMode) return Promise.resolve(null)
  const currentFrame = usePlaybackStore.getState().currentFrame
  useCodeWindowBridgeStore.getState().startWrite()
  const outcome = recordingQueue
    .then(async (): Promise<RecordingOutcome> => {
      if (
        !inProject() ||
        useAnnotationRetagStore.getState().session ||
        useCodeWindowStore.getState().isEditMode
      )
        return null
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
        if (!inProject()) return null
        if (!closed) throw new Error('Pending annotation could not be closed')
        pending.clearPending()
        emitAnnotationChanged({
          projectDir: project.projectDir,
          projectId: project.id,
        })
        if (pending.pendingButtonId === buttonId)
          return { kind: 'ended', annotation: closed }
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
      if (!inProject()) return null
      if (!created) throw new Error('Annotation was not created')
      useCodeWindowStore.getState().setPending(buttonId, id)
      emitAnnotationChanged({
        projectDir: project.projectDir,
        projectId: project.id,
      })
      return { kind: 'started', annotation: created }
    })
    .catch((error): RecordingOutcome => {
      logger.error('Code window annotation failed', { error })
      return 'failed'
    })
    .finally(() => {
      useCodeWindowBridgeStore.getState().endWrite()
    })
  recordingQueue = outcome
  return outcome
}
