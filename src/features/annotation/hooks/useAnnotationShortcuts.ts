import { useEffect, useRef } from 'react'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { logger } from '@/lib/logger'
import { toast } from 'sonner'

interface PendingAnnotation {
  id: string
  key: string
}

export function useAnnotationShortcuts() {
  // Track pending annotation (open but not yet closed)
  const pendingRef = useRef<PendingAnnotation | null>(null)

  useEffect(() => {
    const handleKeyDown = async (e: KeyboardEvent) => {
      // Ignore inputs (incl. contenteditable, e.g. rich-text fields)
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        return
      }

      // Modifier combos (⌘K palette, ⌘, preferences, etc.) are app-level
      // shortcuts, not single-key annotation triggers. Without this, a
      // code-window button bound to e.g. "k" also fired on ⌘K, creating a
      // stray annotation while opening the command palette.
      if (e.metaKey || e.ctrlKey || e.altKey) return

      // While the command palette or any modal dialog is open it owns the
      // keyboard — don't let annotation shortcuts fire underneath it (e.g. when
      // focus is on a dialog button/item rather than a text input).
      if (
        useUIStore.getState().commandPaletteOpen ||
        document.querySelector('[role="dialog"][data-state="open"]')
      ) {
        return
      }

      if (e.repeat) return

      const codeWindowStore = useCodeWindowStore.getState()
      const shortcuts = codeWindowStore.shortcuts
      const layout = codeWindowStore.layout

      const currentProject = useProjectStore.getState().currentProject

      if (!currentProject || !layout) return

      const key = e.key.toLowerCase()
      const button = shortcuts[key]

      if (button && button.buttonType !== 'text') {
        e.preventDefault()
        const pending = pendingRef.current

        const currentFrame = usePlaybackStore.getState().currentFrame
        const annotationStore = useAnnotationStore.getState()
        const annotations = annotationStore.annotations
        const addAnnotation = annotationStore.addAnnotation
        const updateAnnotation = annotationStore.updateAnnotation

        // Close a known-pending open-ended annotation by setting endFrame.
        // Caller must already have verified `pending` is non-null and resolved
        // it from `annotations` — this fn does not branch on missing data so
        // the no-pending path stays fully synchronous (some callers' tests
        // assert add-annotation is invoked without an awaited microtask).
        const closePending = async (
          pendingId: string,
          verb: 'closed' | 'auto-closed'
        ) => {
          const annotationToClose = annotations.find(a => a.id === pendingId)
          if (!annotationToClose) return undefined
          await updateAnnotation(
            currentProject.projectDir,
            {
              id: pendingId,
              projectId: currentProject.id,
              startFrame: null,
              endFrame: currentFrame,
              label: null,
              notes: null,
            },
            true
          )
          logger.info(
            `Annotation ${verb}: ${annotationToClose.label} at frame ${currentFrame}`
          )
          return annotationToClose
        }

        try {
          // Case 1: Same key pressed again → close current annotation only.
          if (pending && pending.key === key) {
            const closed = await closePending(pending.id, 'closed')
            if (closed) {
              toast.success(`Annotation Closed`, {
                description: `${closed.label} ended at frame ${currentFrame}`,
              })
            }
            pendingRef.current = null
            return
          }

          // Case 2: Different key with pending → auto-close previous, then add.
          if (pending) {
            await closePending(pending.id, 'auto-closed')
          }

          // Create new annotation using CodeButton fields
          await addAnnotation(
            currentProject.projectDir,
            {
              id: null,
              projectId: currentProject.id,
              startFrame: currentFrame,
              endFrame: null,
              category: button.category,
              subcategory: button.subcategory,
              label: (() => {
                if (!button.subcategory) return button.label
                const normLabel = button.label
                  .toLowerCase()
                  .replace(/[^a-z0-9]/g, '')
                const normSub = button.subcategory
                  .toLowerCase()
                  .replace(/[^a-z0-9]/g, '')
                if (
                  normLabel === normSub ||
                  (normLabel === 'delayrecovery' &&
                    normSub === 'delayandrecovery')
                ) {
                  return ''
                }
                return button.label
              })(),
              coderId: 'user',
              schemeVersion: layout.version,
              notes: null,
              tags: null,
            },
            false,
            true
          ) // skipUndo=false, skipContinuity=true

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
  }, [])
}
