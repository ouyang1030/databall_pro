import {
  emitCodeWindowResult,
  type ButtonFeedback,
  type CodeWindowRequest,
  type CodeWindowSnapshot,
} from '@/lib/cross-window-sync'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { triggerButton } from './triggerCodeButton'

/** Revision fences mode transitions; sequence orders draft/pending snapshots. */
let latestStart = 0

export function createCodeWindowAuthority(
  publish: (state: CodeWindowSnapshot) => void
) {
  const authorityId = crypto.randomUUID()
  const authorityStartedAt = (latestStart = Math.max(
    Date.now(),
    latestStart + 1
  ))
  let revision = 0
  let sequence = 0
  let previousMode = ''
  let connected = false
  let clientId: string | null = null
  const seen = new Set<string>()
  const broadcast = () => {
    const project = useProjectStore.getState().currentProject
    const retag = useAnnotationRetagStore.getState()
    const code = useCodeWindowStore.getState()
    const mode = JSON.stringify([
      project?.id,
      project?.projectDir,
      retag.session?.id,
      retag.session?.phase,
      code.isEditMode,
      connected,
      clientId,
    ])
    if (mode !== previousMode) {
      revision++
      previousMode = mode
    }
    const snapshot: CodeWindowSnapshot = {
      authorityId,
      clientId,
      authorityStartedAt,
      revision,
      sequence: ++sequence,
      connected,
      projectId: project?.id ?? null,
      projectDir: project?.projectDir ?? null,
      session: retag.session,
      error: retag.error,
      isEditMode: code.isEditMode,
      pendingButtonId: code.pendingButtonId,
      pendingAnnotationId: code.pendingAnnotationId,
      targetQualifiers: code.targetQualifiers,
      targetTeam: code.targetTeam,
      targetCodes: code.targetCodes,
    }
    publish(snapshot)
    return snapshot
  }
  const handle = async (request: CodeWindowRequest) => {
    if (request.sourceWindow !== 'code-window') return
    const state = broadcast()
    if (request.kind === 'snapshot') return
    if (seen.has(request.id)) return
    seen.add(request.id)
    if (seen.size > 500) seen.delete(seen.values().next().value as string)
    if (request.authorityId !== authorityId) return
    if (request.kind === 'closed') {
      if (request.clientId !== clientId) return
      connected = false
      clientId = null
      useUIStore.getState().setCodeWindowOpen(false)
      useAnnotationRetagStore.getState().cancel()
      broadcast()
      return
    }
    if (request.projectId !== state.projectId) return
    if (
      request.revision !== revision ||
      request.sessionId !== (state.session?.id ?? null)
    )
      return
    if (request.kind === 'ready') {
      connected = true
      clientId = request.clientId
      useUIStore.getState().setCodeWindowOpen(true)
      broadcast()
      return
    }
    if (!connected || request.clientId !== clientId) return
    if (request.kind === 'cancel') useAnnotationRetagStore.getState().cancel()
    else if (request.kind === 'commit')
      await useAnnotationRetagStore.getState().commit()
    else if (request.kind === 'edit') {
      if (state.session?.phase === 'saving') return
      useCodeWindowStore.getState().setEditMode(request.isEditMode)
      useAnnotationRetagStore.getState().validate()
    } else if (request.kind === 'tag') {
      let feedback: ButtonFeedback | null = null
      await triggerButton(request.buttonId, key => {
        feedback = key
      })
      await emitCodeWindowResult({
        authorityId,
        clientId: request.clientId,
        projectId: request.projectId,
        requestId: request.id,
        feedback,
      })
    }
    broadcast()
  }
  return { broadcast, handle }
}
