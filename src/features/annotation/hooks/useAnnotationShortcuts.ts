import { useEffect, useRef } from 'react'
import { useCodeStore } from '@/shared/stores/codeStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { logger } from '@/lib/logger'
import { toast } from 'sonner'

interface PendingAnnotation {
  id: string
  key: string
}

export function useAnnotationShortcuts() {
  const shortcuts = useCodeStore(state => state.shortcuts)
  const activeScheme = useCodeStore(state => state.activeScheme)

  const addAnnotation = useAnnotationStore(state => state.addAnnotation)
  const updateAnnotation = useAnnotationStore(state => state.updateAnnotation)
  const annotations = useAnnotationStore(state => state.annotations)

  const currentProject = useProjectStore(state => state.currentProject)

  // Use currentFrame directly from playbackStore
  const currentFrame = usePlaybackStore(state => state.currentFrame)

  // Track pending annotation (open but not yet closed)
  const pendingRef = useRef<PendingAnnotation | null>(null)

  useEffect(() => {
    const handleKeyDown = async (e: KeyboardEvent) => {
      // Ignore inputs
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return
      }

      if (e.repeat) return // Avoid spamming on key hold

      const key = e.key.toLowerCase()
      const context = shortcuts[key]

      if (context && currentProject && activeScheme) {
        e.preventDefault()
        const { formation, phase, subphase } = context
        const pending = pendingRef.current

        try {
          // Case 1: Same key pressed again → Close current annotation
          if (pending && pending.key === key) {
            const annotationToClose = annotations.find(a => a.id === pending.id)
            if (annotationToClose) {
              await updateAnnotation(
                currentProject.projectDir,
                {
                  id: pending.id,
                  projectId: currentProject.id,
                  startFrame: null,
                  endFrame: currentFrame,
                  label: null,
                  notes: null,
                },
                true
              ) // Skip undo for simplicity

              logger.info(
                `Annotation closed: ${annotationToClose.label} at frame ${currentFrame}`
              )
              toast.success(`Annotation Closed`, {
                description: `${annotationToClose.label} ended at frame ${currentFrame}`,
              })
            }
            pendingRef.current = null
            return
          }

          // Case 2: Different key (or no pending) → Close previous if exists, then create new
          if (pending) {
            const annotationToClose = annotations.find(a => a.id === pending.id)
            if (annotationToClose) {
              await updateAnnotation(
                currentProject.projectDir,
                {
                  id: pending.id,
                  projectId: currentProject.id,
                  startFrame: null,
                  endFrame: currentFrame,
                  label: null,
                  notes: null,
                },
                true
              )

              logger.info(
                `Annotation auto-closed: ${annotationToClose.label} at frame ${currentFrame}`
              )
            }
          }

          // Create new annotation
          await addAnnotation(currentProject.projectDir, {
            id: null, // Backend generates UUID
            projectId: currentProject.id,
            startFrame: currentFrame,
            endFrame: null,
            category: phase.name,
            subcategory: subphase.name,
            label: formation.name,
            coderId: 'user',
            schemeVersion: activeScheme.version,
            notes: null,
            tags: null,
          })

          // addAnnotation sets selectedAnnotationId to the new annotation's ID
          const selectedId = useAnnotationStore.getState().selectedAnnotationId
          if (selectedId) {
            pendingRef.current = { id: selectedId, key }
          }

          logger.info(
            `Annotation created: ${formation.name} at frame ${currentFrame}`
          )
          toast.success(`Annotation Added`, {
            description: `${formation.name} at frame ${currentFrame}`,
          })
        } catch (err) {
          logger.error('Shortcut action failed', { error: err })
          toast.error('Failed to add annotation')
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    shortcuts,
    currentProject,
    activeScheme,
    currentFrame,
    addAnnotation,
    updateAnnotation,
    annotations,
  ])
}
