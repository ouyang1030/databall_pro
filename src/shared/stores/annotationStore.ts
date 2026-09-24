import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import { commands } from '@/lib/bindings'
import type {
  Annotation,
  CreateAnnotation,
  UpdateAnnotation,
  RetagAnnotation,
  RetagAnnotationResult,
} from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { containsTagSeparator } from '@/lib/tag-separator'
import { useProjectStore } from './projectStore'
import {
  annotationTag,
  tagName,
} from '@/features/annotation/utils/annotationTag'
import i18n from '@/i18n/config'
import { usePlaybackStore } from './playbackStore'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'

let mutationRevision = 0
let loadRequest = 0

function currentProjectGuard() {
  const { currentProject, projectEpoch } = useProjectStore.getState()
  return () => {
    const current = useProjectStore.getState()
    return (
      current.projectEpoch === projectEpoch &&
      current.currentProject?.projectDir === currentProject?.projectDir &&
      current.currentProject?.id === currentProject?.id
    )
  }
}

interface AnnotationState {
  annotations: Annotation[]
  selectedAnnotationId: string | null
  isLoading: boolean
  error: string | null
}

interface AnnotationActions {
  loadAnnotations: (projectPath: string, projectId: string) => Promise<void>
  addAnnotation: (
    projectPath: string,
    input: CreateAnnotation,
    skipUndo?: boolean,
    skipContinuity?: boolean
  ) => Promise<Annotation | null>
  updateAnnotation: (
    projectPath: string,
    input: UpdateAnnotation,
    skipUndo?: boolean
  ) => Promise<Annotation | null>
  deleteAnnotation: (
    projectPath: string,
    annotationId: string,
    skipUndo?: boolean
  ) => Promise<boolean>
  retagAnnotation: (
    projectPath: string,
    input: RetagAnnotation,
    skipUndo?: boolean
  ) => Promise<RetagAnnotationResult & { commandId: string | null }>
  selectAnnotation: (id: string | null) => void
  clearAnnotations: () => void
  generateClipForAnnotation: (
    projectPath: string,
    videoPath: string,
    annotationId: string,
    category: string,
    startFrame: number,
    endFrame: number
  ) => Promise<string | null>
}

export const useAnnotationStore = create<AnnotationState & AnnotationActions>()(
  devtools(
    (set, get) => ({
      annotations: [],
      selectedAnnotationId: null,
      isLoading: false,
      error: null,

      clearAnnotations: () => {
        mutationRevision++
        loadRequest++
        set({
          annotations: [],
          selectedAnnotationId: null,
          error: null,
          isLoading: false,
        })
      },

      loadAnnotations: async (projectPath, projectId) => {
        const request = ++loadRequest
        const revision = mutationRevision
        const isCurrent = currentProjectGuard()
        set({ isLoading: true, error: null })
        try {
          const result = await commands.getProjectAnnotations(
            projectPath,
            projectId
          )
          if (!isCurrent() || request !== loadRequest) return
          if (revision !== mutationRevision)
            return await get().loadAnnotations(projectPath, projectId)
          if (result.status === 'ok') {
            set({ annotations: result.data })
            logger.info('Annotations loaded', { count: result.data.length })
          } else {
            set({ error: result.error.message })
            logger.error('Failed to load annotations', { error: result.error })
          }
        } catch (e) {
          if (!isCurrent() || request !== loadRequest) return
          set({ error: 'Unexpected error loading annotations' })
          logger.error('Unexpected error loading annotations', { error: e })
        } finally {
          if (isCurrent() && request === loadRequest) set({ isLoading: false })
        }
      },

      addAnnotation: async (
        projectPath,
        input,
        skipUndo = false,
        skipContinuity = false
      ) => {
        const isCurrent = currentProjectGuard()
        set({ error: null })
        try {
          // Calculate endFrame if not provided (Continuity Logic)
          // Skipped for code window recording — endFrame is set by the second toggle click
          const finalInput = { ...input }
          if (finalInput.endFrame === null && !skipContinuity) {
            const state = get()
            const sortedAnnotations = [...state.annotations].sort(
              (a, b) => a.startFrame - b.startFrame
            )
            const nextAnnotation = sortedAnnotations.find(
              a => a.startFrame > finalInput.startFrame
            )

            if (nextAnnotation) {
              finalInput.endFrame = nextAnnotation.startFrame
            }
          }

          const result = await commands.createAnnotation(
            projectPath,
            finalInput
          )
          if (!isCurrent()) return null
          if (result.status === 'ok') {
            const newAnnotation = result.data

            // Find the previous annotation (latest one before this one)
            // We want to "close" it by setting its endFrame to the new annotation's startFrame
            const state = get() // Refresh state in case it changed (unlikely in microtask but safe)
            const sortedAnnotations = [...state.annotations].sort(
              (a, b) => a.startFrame - b.startFrame
            )
            // Auto-close the previous open annotation (Continuity Logic)
            // Skipped for code window recording
            if (!skipContinuity) {
              const previousAnnotation = sortedAnnotations
                .filter(a => a.startFrame < newAnnotation.startFrame)
                .pop()

              if (previousAnnotation && !previousAnnotation.endFrame) {
                await get().updateAnnotation(
                  projectPath,
                  {
                    id: previousAnnotation.id,
                    projectId: previousAnnotation.projectId,
                    startFrame: null,
                    endFrame: newAnnotation.startFrame,
                    label: null,
                    notes: null,
                  },
                  true
                )
              }
            }

            if (!isCurrent()) return null
            mutationRevision++
            set(state => ({
              annotations: [...state.annotations, newAnnotation],
              selectedAnnotationId: newAnnotation.id,
            }))
            logger.info('Annotation created', {
              id: newAnnotation.id,
              label: newAnnotation.label,
            })

            if (!skipUndo) {
              const { pushCommand } = await import('./undoStore').then(m =>
                m.useUndoStore.getState()
              )
              if (!isCurrent()) return null
              pushCommand({
                id: `create-${newAnnotation.id}`,
                description: `Add ${newAnnotation.label}`,
                execute: async () => {
                  const created = await get().addAnnotation(
                    projectPath,
                    { ...input, id: newAnnotation.id },
                    true,
                    skipContinuity
                  )
                  if (!created) throw new Error('Annotation recreation failed')
                },
                undo: async () => {
                  const deleted = await get().deleteAnnotation(
                    projectPath,
                    newAnnotation.id,
                    true
                  )
                  if (!deleted) throw new Error('Annotation deletion failed')
                  // Note: We aren't reverting the previous annotation's endFrame here.
                  // That would require a complex transaction-like undo.
                  // For now accepting this limitation.
                },
              })
            }
            return newAnnotation
          } else {
            set({ error: result.error.message })
            logger.error('Failed to create annotation', { error: result.error })
          }
        } catch (e) {
          if (!isCurrent()) return null
          set({ error: 'Unexpected error creating annotation' })
          logger.error('Unexpected error creating annotation', { error: e })
        }
        return null
      },

      updateAnnotation: async (projectPath, input, skipUndo = false) => {
        const isCurrent = currentProjectGuard()
        set({ error: null })
        try {
          // Fetch previous state for undo
          const prevAnnotation = get().annotations.find(a => a.id === input.id)
          if (!prevAnnotation) {
            logger.warn('Update failed: Annotation not found in store', {
              id: input.id,
            })
            return null
          }

          const result = await commands.updateAnnotation(projectPath, input)
          if (!isCurrent()) return null
          if (result.status === 'ok') {
            const updated = result.data
            mutationRevision++
            set(state => ({
              annotations: state.annotations.map(a =>
                a.id === updated.id ? updated : a
              ),
            }))
            logger.info('Annotation updated', { id: updated.id })

            if (!skipUndo) {
              const { pushCommand } = await import('./undoStore').then(m =>
                m.useUndoStore.getState()
              )
              if (!isCurrent()) return null
              pushCommand({
                id: `update-${updated.id}-${Date.now()}`,
                description: `Update ${updated.label}`,
                execute: async () => {
                  const updated = await get().updateAnnotation(
                    projectPath,
                    input,
                    true
                  )
                  if (!updated) throw new Error('Annotation update failed')
                },
                undo: async () => {
                  const result = await commands.restoreAnnotation(
                    projectPath,
                    prevAnnotation
                  )
                  if (result.status === 'error') {
                    throw new Error(result.error.message)
                  }
                  if (!isCurrent()) return
                  mutationRevision++
                  set(state => ({
                    annotations: state.annotations.map(annotation =>
                      annotation.id === result.data.id
                        ? result.data
                        : annotation
                    ),
                  }))
                },
              })
            }
            return updated
          } else {
            set({ error: result.error.message })
            logger.error('Failed to update annotation', { error: result.error })
          }
        } catch (e) {
          if (!isCurrent()) return null
          set({ error: 'Unexpected error updating annotation' })
          logger.error('Unexpected error updating annotation', { error: e })
        }
        return null
      },

      deleteAnnotation: async (projectPath, annotationId, skipUndo = false) => {
        const isCurrent = currentProjectGuard()
        set({ isLoading: true, error: null })
        try {
          // Get annotation before deleting for Undo
          const noteToDelete = get().annotations.find(
            a => a.id === annotationId
          )
          if (!noteToDelete) {
            logger.warn('Delete failed: Annotation local state missing', {
              id: annotationId,
            })
            return false
          }

          const result = await commands.deleteAnnotation(
            projectPath,
            annotationId
          )
          if (!isCurrent()) return false
          if (result.status === 'ok') {
            mutationRevision++
            set(state => ({
              annotations: state.annotations.filter(a => a.id !== annotationId),
              selectedAnnotationId:
                state.selectedAnnotationId === annotationId
                  ? null
                  : state.selectedAnnotationId,
            }))
            logger.info('Annotation deleted', { id: annotationId })

            if (!skipUndo) {
              const { pushCommand } = await import('./undoStore').then(m =>
                m.useUndoStore.getState()
              )
              if (!isCurrent()) return false
              pushCommand({
                id: `delete-${annotationId}`,
                description: `Delete ${noteToDelete.label}`,
                execute: async () => {
                  const deleted = await get().deleteAnnotation(
                    projectPath,
                    annotationId,
                    true
                  )
                  if (!deleted) throw new Error('Annotation deletion failed')
                },
                undo: async () => {
                  const result = await commands.restoreAnnotation(
                    projectPath,
                    noteToDelete
                  )
                  if (result.status === 'error') {
                    throw new Error(result.error.message)
                  }
                  if (!isCurrent()) return
                  mutationRevision++
                  set(state => ({
                    annotations: [...state.annotations, result.data],
                    selectedAnnotationId: result.data.id,
                  }))
                },
              })
            }
            return true
          } else {
            set({ error: result.error.message })
          }
        } catch (e) {
          if (!isCurrent()) return false
          set({ error: 'Unexpected error deleting annotation' })
          logger.error('Unexpected error deleting annotation', { error: e })
        } finally {
          if (isCurrent()) set({ isLoading: false })
        }
        return false
      },

      retagAnnotation: async (projectPath, input, skipUndo = false) => {
        const projectEpoch = useProjectStore.getState().projectEpoch
        const inProject = () => {
          const project = useProjectStore.getState().currentProject
          return (
            useProjectStore.getState().projectEpoch === projectEpoch &&
            project?.id === input.projectId &&
            project.projectDir === projectPath
          )
        }
        if (!inProject())
          throw new Error(i18n.t('timeline.retag.projectChanged'))
        // The backend rejects this too, but as a Validation error, which
        // below means "tag changed underneath" — check first to say why.
        const { category, subcategory, label } = input.tag
        const withSeparator = [category, subcategory, label].find(
          containsTagSeparator
        )
        if (withSeparator)
          throw new Error(
            i18n.t('timeline.retag.separator', { value: withSeparator })
          )
        const result = await commands
          .retagAnnotation(projectPath, input)
          .catch(error => {
            logger.error('Tag replacement command unavailable', { error })
            throw new Error(i18n.t('timeline.retag.failed'))
          })
        if (result.status === 'error') {
          logger.error('Tag replacement failed', { error: result.error })
          const key =
            result.error.type === 'Validation'
              ? 'timeline.retag.conflict'
              : result.error.type === 'NotFound'
                ? 'timeline.retag.missing'
                : 'timeline.retag.failed'
          throw new Error(i18n.t(key))
        }
        if (!inProject())
          throw new Error(i18n.t('timeline.retag.projectChanged'))
        const { annotation, previousTag, changed } = result.data
        if (changed) mutationRevision++
        set(state => ({
          annotations: state.annotations.map(a =>
            a.id === annotation.id ? annotation : a
          ),
          error: null,
        }))
        let commandId: string | null = null
        if (changed && !skipUndo) {
          const { useUndoStore } = await import('./undoStore')
          if (!inProject())
            throw new Error(i18n.t('timeline.retag.projectChanged'))
          const nextTag = annotationTag(annotation)
          commandId = `retag-${annotation.id}-${crypto.randomUUID()}`
          useUndoStore.getState().pushCommand({
            id: commandId,
            description: i18n.t('timeline.retag.undoDescription', {
              tag: tagName(nextTag),
            }),
            undo: async () => {
              await get().retagAnnotation(
                projectPath,
                { ...input, expectedTag: nextTag, tag: previousTag },
                true
              )
            },
            execute: async () => {
              await get().retagAnnotation(
                projectPath,
                { ...input, expectedTag: previousTag, tag: nextTag },
                true
              )
            },
          })
        }
        return { ...result.data, commandId }
      },

      selectAnnotation: id => {
        set({ selectedAnnotationId: id })
      },

      generateClipForAnnotation: async (
        projectPath,
        videoPath,
        annotationId,
        category,
        startFrame,
        endFrame
      ) => {
        try {
          const frameIndex = usePlaybackStore.getState().frameIndex
          const startTime = presentationTimeOfFrame(frameIndex, startFrame)
          const endTime = presentationTimeOfFrame(frameIndex, endFrame)
          logger.info('Generating clip for annotation', {
            annotationId,
            startFrame,
            endFrame,
            startTime,
            endTime,
          })

          // Call backend to generate clip
          const result = await commands.autoClipAnnotation(
            projectPath,
            videoPath,
            annotationId,
            category,
            startTime,
            endTime
          )

          if (result.status === 'ok') {
            const clipPath = result.data

            // Update annotation with clip path
            await commands.updateAnnotationClipPath(
              projectPath,
              annotationId,
              clipPath
            )

            // Update local state
            mutationRevision++
            set(state => ({
              annotations: state.annotations.map(a =>
                a.id === annotationId ? { ...a, clipPath } : a
              ),
            }))

            logger.info('Clip generated successfully', {
              annotationId,
              clipPath,
            })
            return clipPath // Return the path
          } else {
            // Throw error with backend message so UI can display it
            const errorMessage =
              result.error.message || 'Failed to generate clip'
            logger.error('Failed to generate clip', { error: result.error })
            throw new Error(errorMessage)
          }
        } catch (err) {
          logger.error('Unexpected error generating clip', { error: err })
          // Re-throw the error so UI can display it
          throw err instanceof Error
            ? err
            : new Error('Unexpected error generating clip')
        }
      },
    }),
    { name: 'annotation-store' }
  )
)
