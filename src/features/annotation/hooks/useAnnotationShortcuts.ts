import { useEffect, useRef } from 'react'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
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
  const shortcuts = useCodeWindowStore(state => state.shortcuts)
  const layout = useCodeWindowStore(state => state.layout)

  const addAnnotation = useAnnotationStore(state => state.addAnnotation)
  const updateAnnotation = useAnnotationStore(state => state.updateAnnotation)
  const annotations = useAnnotationStore(state => state.annotations)

  const currentProject = useProjectStore(state => state.currentProject)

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

      if (e.repeat) return

      const key = e.key.toLowerCase()
      const button = shortcuts[key]

      if (button && currentProject && layout) {
        e.preventDefault()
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
              )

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

          // Create new annotation using CodeButton fields
          await addAnnotation(currentProject.projectDir, {
            id: null,
            projectId: currentProject.id,
            startFrame: currentFrame,
            endFrame: null,
            category: button.category,
            subcategory: button.subcategory,
            label: button.label,
            coderId: 'user',
            schemeVersion: layout.version,
            notes: null,
            tags: null,
          }, false, true) // skipUndo=false, skipContinuity=true

          const selectedId = useAnnotationStore.getState().selectedAnnotationId
          if (selectedId) {
            pendingRef.current = { id: selectedId, key }
          }

          logger.info(
            `Annotation created: ${button.label} at frame ${currentFrame}`
          )
          toast.success(`Annotation Added`, {
            description: `${button.label} at frame ${currentFrame}`,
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
    layout,
    currentFrame,
    addAnnotation,
    updateAnnotation,
    annotations,
  ])
}
