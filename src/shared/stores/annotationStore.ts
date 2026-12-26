import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import { commands } from '@/lib/bindings'
import type {
  Annotation,
  CreateAnnotation,
  FifaTimelineImport,
  FifaTimelineOptions,
  Qualifier,
  UpdateAnnotation,
  RetagAnnotation,
  RetagAnnotationResult,
  TeamSide,
} from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { containsTagSeparator } from '@/lib/tag-separator'
import { captureProjectGuard, useProjectStore } from './projectStore'
import {
  annotationTag,
  tagName,
} from '@/features/annotation/utils/annotationTag'
import i18n from '@/i18n/config'
import { useCodeWindowStore } from './codeWindowStore'
import { usePlaybackStore } from './playbackStore'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'

let mutationRevision = 0
let loadRequest = 0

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
    recordingButtonId?: string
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
  /**
   * Replace an annotation's qualifiers. The backend writes only if the stored
   * list still equals `expected` (by default the store's copy), so two windows
   * cannot overwrite each other. One undo step unless `skipUndo`; null when
   * the save fails.
   */
  setQualifiers: (
    projectPath: string,
    annotationId: string,
    qualifiers: Qualifier[],
    options?: { skipUndo?: boolean; expected?: Qualifier[] }
  ) => Promise<Annotation | null>
  /**
   * Set or clear an annotation's team, on the same terms as setQualifiers:
   * written only while the stored team is still `expected` (by default the
   * store's copy). One undo step unless `skipUndo`; null when the save fails.
   */
  setTeam: (
    projectPath: string,
    annotationId: string,
    team: TeamSide | null,
    options?: { skipUndo?: boolean; expected?: TeamSide | null }
  ) => Promise<Annotation | null>
  /**
   * Imports a FIFA timeline as coder FIFA, replacing earlier FIFA annotations,
   * as one undo step; throws the backend's reason on failure.
   */
  importFifaTimeline: (
    projectPath: string,
    timelinePath: string,
    options: FifaTimelineOptions
  ) => Promise<FifaTimelineImport>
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
        const isCurrent = captureProjectGuard()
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
        recordingButtonId
      ) => {
        const isCurrent = captureProjectGuard()
        set({ error: null })
        try {
          const result = await commands.createAnnotation(projectPath, input)
          if (!isCurrent()) return null
          if (result.status === 'ok') {
            const newAnnotation = result.data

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
                    true
                  )
                  if (!created) throw new Error('Annotation recreation failed')
                  if (recordingButtonId) {
                    const code = useCodeWindowStore.getState()
                    code.setPending(recordingButtonId, created.id)
                    code.setLastRecorded(created.id)
                  }
                },
                undo: async () => {
                  const deleted = await get().deleteAnnotation(
                    projectPath,
                    newAnnotation.id,
                    true
                  )
                  if (!deleted) throw new Error('Annotation deletion failed')
                  const code = useCodeWindowStore.getState()
                  if (code.pendingAnnotationId === newAnnotation.id)
                    code.clearPending()
                  if (code.lastRecordedAnnotationId === newAnnotation.id)
                    code.setLastRecorded(null)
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
        const isCurrent = captureProjectGuard()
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
              const code = useCodeWindowStore.getState()
              const endedButton =
                prevAnnotation.endFrame === null &&
                updated.endFrame !== null &&
                code.pendingAnnotationId === updated.id
                  ? code.pendingButtonId
                  : null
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
                  if (endedButton) {
                    const current = useCodeWindowStore.getState()
                    if (current.pendingAnnotationId === updated.id)
                      current.clearPending()
                    current.setLastRecorded(updated.id)
                  }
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
                  if (endedButton) {
                    code.setPending(endedButton, result.data.id)
                    code.setLastRecorded(result.data.id)
                  }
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
        const isCurrent = captureProjectGuard()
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
        const isCurrent = captureProjectGuard()
        const project = useProjectStore.getState().currentProject
        if (
          project?.id !== input.projectId ||
          project.projectDir !== projectPath
        )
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
        if (!isCurrent())
          throw new Error(i18n.t('timeline.retag.projectChanged'))
        const { annotation, previousTag, previousTeam, changed } = result.data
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
          if (!isCurrent())
            throw new Error(i18n.t('timeline.retag.projectChanged'))
          const nextTag = annotationTag(annotation)
          const nextTeam = annotation.team
          commandId = `retag-${annotation.id}-${crypto.randomUUID()}`
          useUndoStore.getState().pushCommand({
            id: commandId,
            description: i18n.t('timeline.retag.undoDescription', {
              tag: tagName(nextTag),
            }),
            undo: async () => {
              await get().retagAnnotation(
                projectPath,
                {
                  ...input,
                  expectedTag: nextTag,
                  tag: previousTag,
                  expectedTeam: nextTeam,
                  team: previousTeam,
                },
                true
              )
            },
            execute: async () => {
              await get().retagAnnotation(
                projectPath,
                {
                  ...input,
                  expectedTag: previousTag,
                  tag: nextTag,
                  expectedTeam: previousTeam,
                  team: nextTeam,
                },
                true
              )
            },
          })
        }
        return { ...result.data, commandId }
      },

      setQualifiers: async (projectPath, annotationId, qualifiers, options) => {
        const isCurrent = captureProjectGuard()
        const annotation = get().annotations.find(a => a.id === annotationId)
        if (!annotation) return null
        try {
          const result = await commands.setAnnotationQualifiers(projectPath, {
            id: annotation.id,
            projectId: annotation.projectId,
            expected: options?.expected ?? annotation.qualifiers,
            qualifiers,
          })
          if (!isCurrent()) return null
          if (result.status === 'error') {
            logger.error('Failed to set annotation qualifiers', {
              error: result.error,
            })
            set({ error: result.error.message })
            return null
          }
          const { annotation: updated, previous, changed } = result.data
          if (changed) mutationRevision++
          set(state => ({
            annotations: state.annotations.map(a =>
              a.id === updated.id ? updated : a
            ),
            error: null,
          }))
          if (changed && !options?.skipUndo) {
            const { useUndoStore } = await import('./undoStore')
            if (!isCurrent()) return updated
            const next = updated.qualifiers
            // Each step compares against what it wrote: an undo after another
            // window changed the list fails instead of discarding that change.
            useUndoStore.getState().pushCommand({
              id: `qualifiers-${updated.id}-${crypto.randomUUID()}`,
              description: i18n.t('qualifiers.undoDescription', {
                label: updated.label,
              }),
              undo: async () => {
                const undone = await get().setQualifiers(
                  projectPath,
                  updated.id,
                  previous,
                  { skipUndo: true, expected: next }
                )
                if (!undone) throw new Error('Qualifier undo failed')
              },
              execute: async () => {
                const redone = await get().setQualifiers(
                  projectPath,
                  updated.id,
                  next,
                  { skipUndo: true, expected: previous }
                )
                if (!redone) throw new Error('Qualifier redo failed')
              },
            })
          }
          return updated
        } catch (e) {
          if (!isCurrent()) return null
          logger.error('Unexpected error setting annotation qualifiers', {
            error: e,
          })
          return null
        }
      },

      setTeam: async (projectPath, annotationId, team, options) => {
        const isCurrent = captureProjectGuard()
        const annotation = get().annotations.find(a => a.id === annotationId)
        if (!annotation) return null
        const expected =
          options && 'expected' in options
            ? (options.expected ?? null)
            : annotation.team
        try {
          const result = await commands.setAnnotationTeam(projectPath, {
            id: annotation.id,
            projectId: annotation.projectId,
            expected,
            team,
          })
          if (!isCurrent()) return null
          if (result.status === 'error') {
            logger.error('Failed to set annotation team', {
              error: result.error,
            })
            set({ error: result.error.message })
            return null
          }
          const { annotation: updated, previous, changed } = result.data
          if (changed) mutationRevision++
          set(state => ({
            annotations: state.annotations.map(a =>
              a.id === updated.id ? updated : a
            ),
            error: null,
          }))
          if (changed && !options?.skipUndo) {
            const { useUndoStore } = await import('./undoStore')
            if (!isCurrent()) return updated
            const next = updated.team
            // Like qualifiers: each step expects what it wrote, so an undo
            // after another window changed the team fails instead.
            useUndoStore.getState().pushCommand({
              id: `team-${updated.id}-${crypto.randomUUID()}`,
              description: i18n.t('annotation.team.undoDescription', {
                label: updated.label || updated.subcategory || updated.category,
              }),
              undo: async () => {
                const undone = await get().setTeam(
                  projectPath,
                  updated.id,
                  previous,
                  { skipUndo: true, expected: next }
                )
                if (!undone) throw new Error('Team undo failed')
              },
              execute: async () => {
                const redone = await get().setTeam(
                  projectPath,
                  updated.id,
                  next,
                  { skipUndo: true, expected: previous }
                )
                if (!redone) throw new Error('Team redo failed')
              },
            })
          }
          return updated
        } catch (e) {
          if (!isCurrent()) return null
          logger.error('Unexpected error setting annotation team', {
            error: e,
          })
          return null
        }
      },

      selectAnnotation: id => {
        set({ selectedAnnotationId: id })
      },

      importFifaTimeline: async (projectPath, timelinePath, options) => {
        const isCurrent = captureProjectGuard()
        const result = await commands.importFifaTimeline(
          projectPath,
          timelinePath,
          options
        )
        if (result.status === 'error') throw new Error(result.error.message)
        const { created, replaced } = result.data
        const projectId = created[0]?.projectId ?? replaced[0]?.projectId
        if (!isCurrent() || !projectId) return result.data
        // One transaction in the backend, then the store.
        const swap = (remove: Annotation[], add: Annotation[]) => {
          const removed = new Set(remove.map(a => a.id))
          mutationRevision++
          set(state => ({
            annotations: [
              ...state.annotations.filter(a => !removed.has(a.id)),
              ...add,
            ],
            selectedAnnotationId:
              state.selectedAnnotationId &&
              removed.has(state.selectedAnnotationId)
                ? null
                : state.selectedAnnotationId,
            error: null,
          }))
        }
        const replaceStored = async (
          remove: Annotation[],
          add: Annotation[]
        ) => {
          const swapped = await commands.replaceAnnotations(
            projectPath,
            projectId,
            remove.map(a => a.id),
            add
          )
          if (swapped.status === 'error') throw new Error(swapped.error.message)
          if (isCurrent()) swap(remove, add)
        }
        swap(replaced, created)
        const { useUndoStore } = await import('./undoStore')
        if (!isCurrent()) return result.data
        useUndoStore.getState().pushCommand({
          id: `fifa-timeline-${crypto.randomUUID()}`,
          description: i18n.t('pitch.fifaTimeline.undoDescription', {
            count: created.length,
          }),
          undo: () => replaceStored(created, replaced),
          execute: () => replaceStored(replaced, created),
        })
        return result.data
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

            const saved = await commands.updateAnnotationClipPath(
              projectPath,
              annotationId,
              clipPath
            )
            if (saved.status === 'error') {
              logger.error('Failed to save clip path', { error: saved.error })
              throw new Error(saved.error.message)
            }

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
            return clipPath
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
