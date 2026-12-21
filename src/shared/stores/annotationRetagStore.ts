import { create } from 'zustand'
import type { AnnotationTag, TeamSide } from '@/lib/bindings'
import { useAnnotationStore } from './annotationStore'
import { useProjectStore } from './projectStore'
import { useCodeWindowStore } from './codeWindowStore'
import { useCodeWindowBridgeStore } from './codeWindowBridgeStore'
import { useUIStore } from './uiStore'
import { useUndoStore } from './undoStore'
import {
  annotationTag,
  codeButtonTag,
  sameTag,
} from '@/features/annotation/utils/annotationTag'
import i18n from '@/i18n/config'
import { toast } from 'sonner'

export interface RetagSession {
  id: string
  projectId: string
  projectDir: string
  annotationId: string
  originalTag: AnnotationTag
  /** The annotation's team when the session began. */
  originalTeam: TeamSide | null
  draftButtonId: string | null
  draftTag: AnnotationTag | null
  /** The team the draft gives: the chosen button's, else the original. */
  draftTeam: TeamSide | null
  phase: 'choosing' | 'saving'
}

interface RetagState {
  session: RetagSession | null
  error: string | null
  lastSaved: { annotationId: string; token: string } | null
  begin: () => void
  chooseTag: (buttonId: string) => void
  commit: () => Promise<void>
  cancel: () => void
  validate: () => void
}

export const useAnnotationRetagStore = create<RetagState>((set, get) => ({
  session: null,
  error: null,
  lastSaved: null,
  begin: () => {
    if (
      get().session ||
      useCodeWindowBridgeStore.getState().busy ||
      useUndoStore.getState().isExecuting
    )
      return
    const project = useProjectStore.getState().currentProject
    const annotations = useAnnotationStore.getState()
    const annotation = annotations.annotations.find(
      a => a.id === annotations.selectedAnnotationId
    )
    const code = useCodeWindowStore.getState()
    if (
      !project ||
      !annotation ||
      annotation.projectId !== project.id ||
      annotation.endFrame === null ||
      annotations.isLoading ||
      code.isEditMode ||
      !code.layout?.buttons.some(b => codeButtonTag(b))
    )
      return
    const ui = useUIStore.getState()
    if (!ui.codeWindowOpen) ui.setCodeWindowEmbedded(true)
    if (useUIStore.getState().codeWindowEmbedded)
      ui.setPitchPanelCollapsed(false)
    set({
      session: {
        id: crypto.randomUUID(),
        projectId: project.id,
        projectDir: project.projectDir,
        annotationId: annotation.id,
        originalTag: annotationTag(annotation),
        originalTeam: annotation.team,
        draftButtonId: null,
        draftTag: null,
        draftTeam: null,
        phase: 'choosing',
      },
      error: null,
    })
  },
  chooseTag: buttonId => {
    const session = get().session
    if (!session || session.phase !== 'choosing') return
    const code = useCodeWindowStore.getState()
    if (code.isEditMode) return
    const button = code.layout?.buttons.find(b => b.id === buttonId)
    const tag = button && codeButtonTag(button)
    if (tag)
      set({
        session: {
          ...session,
          draftButtonId: buttonId,
          draftTag: tag,
          draftTeam: button.team ?? session.originalTeam,
        },
        error: null,
      })
  },
  cancel: () => {
    if (get().session?.phase === 'saving') return
    set({ session: null, error: null })
  },
  validate: () => {
    const session = get().session
    if (!session) return
    const project = useProjectStore.getState().currentProject
    // Detach even an in-flight save when changing projects; its result stays in
    // the original database and must never reappear in this window's new project.
    if (
      project?.id !== session.projectId ||
      project.projectDir !== session.projectDir
    ) {
      set({ session: null, error: null, lastSaved: null })
      return
    }
    if (session.phase === 'saving') return
    const annotation = useAnnotationStore
      .getState()
      .annotations.find(a => a.id === session.annotationId)
    const code = useCodeWindowStore.getState()
    if (
      !annotation ||
      !sameTag(annotation, session.originalTag) ||
      annotation.team !== session.originalTeam ||
      code.isEditMode
    ) {
      set({ session: null, error: null })
      return
    }
    if (session.draftButtonId) {
      const button = code.layout?.buttons.find(
        b => b.id === session.draftButtonId
      )
      const tag = button && codeButtonTag(button)
      if (
        !tag ||
        !session.draftTag ||
        !sameTag(tag, session.draftTag) ||
        (button.team ?? session.originalTeam) !== session.draftTeam
      ) {
        set({
          session: {
            ...session,
            draftButtonId: null,
            draftTag: null,
            draftTeam: null,
          },
          error: i18n.t('timeline.retag.candidateChanged'),
        })
      }
    }
  },
  commit: async () => {
    get().validate()
    const session = get().session
    if (!session || session.phase === 'saving') return
    if (
      !session.draftTag ||
      (sameTag(session.originalTag, session.draftTag) &&
        session.draftTeam === session.originalTeam)
    ) {
      set({ session: null, error: null })
      return
    }
    set({ session: { ...session, phase: 'saving' }, error: null })
    try {
      const result = await useAnnotationStore
        .getState()
        .retagAnnotation(session.projectDir, {
          id: session.annotationId,
          projectId: session.projectId,
          expectedTag: session.originalTag,
          tag: session.draftTag,
          expectedTeam: session.originalTeam,
          team: session.draftTeam,
        })
      if (get().session?.id !== session.id) return
      set({
        session: null,
        error: null,
        lastSaved: {
          annotationId: session.annotationId,
          token: crypto.randomUUID(),
        },
      })
      const commandId = result.commandId
      if (result.changed)
        toast.success(i18n.t('timeline.retag.saved'), {
          action: commandId
            ? {
                label: i18n.t('timeline.retag.undo'),
                onClick: () => {
                  const project = useProjectStore.getState().currentProject
                  const undo = useUndoStore.getState()
                  if (
                    project?.id === session.projectId &&
                    project.projectDir === session.projectDir &&
                    undo.past.at(-1)?.id === commandId &&
                    !get().session
                  )
                    void undo.undo()
                  else toast.info(i18n.t('timeline.retag.undoUnavailable'))
                },
              }
            : undefined,
        })
    } catch (error) {
      if (get().session?.id !== session.id) return
      set({
        session: { ...session, phase: 'choosing' },
        error:
          error instanceof Error
            ? error.message
            : i18n.t('timeline.retag.failed'),
      })
    }
  },
}))
