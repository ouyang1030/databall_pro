import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { useEffect } from 'react'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { logger } from '@/lib/logger'
import { toast } from 'sonner'
import i18n from '@/i18n/config'

export function useAnnotationEditing() {
  useEffect(() => {
    // Register window-level event listener
    const handleKeyDown = async (e: KeyboardEvent) => {
      const isInput =
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)

      if (
        isInput ||
        useUIStore.getState().commandPaletteOpen ||
        document.querySelector(
          '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
        )
      )
        return
      const retag = useAnnotationRetagStore.getState()
      if (retag.session) {
        if (e.isComposing) return
        if (
          e.key === 'Enter' &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.altKey &&
          !e.shiftKey
        ) {
          e.preventDefault()
          if (!e.repeat) await retag.commit()
        } else if (
          e.key === 'Escape' &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.altKey
        ) {
          e.preventDefault()
          retag.cancel()
        } else if (
          ['Delete', 'Backspace', '[', ']'].includes(e.key) ||
          ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z')
        )
          e.preventDefault()
        return
      }

      // Undo/Redo (Cmd+Z / Ctrl+Z) - Global, even if in input? Usually yes for app state
      // But standard inputs have their own undo.
      // Let's allow global undo if NOT in input, OR if modifier used that overrides (hard to say).
      // Safest: Only if not in input.

      const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0
      const cmdKey = isMac ? e.metaKey : e.ctrlKey

      // Undo: Cmd+Z
      if (cmdKey && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        if (!isInput) {
          e.preventDefault()
          // Laying out the Code Window and tagging with it are separate
          // activities, so edit mode decides which history the keystroke
          // belongs to — no focus tracking needed.
          const codeWindow = useCodeWindowStore.getState()
          if (codeWindow.isEditMode) {
            codeWindow.undo()
            return
          }
          const undo = await import('@/shared/stores/undoStore').then(
            m => m.useUndoStore.getState().undo
          )
          await undo()
          return
        }
      }

      // Redo: Cmd+Shift+Z
      if (cmdKey && e.key.toLowerCase() === 'z' && e.shiftKey) {
        if (!isInput) {
          e.preventDefault()
          const codeWindow = useCodeWindowStore.getState()
          if (codeWindow.isEditMode) {
            codeWindow.redo()
            return
          }
          const redo = await import('@/shared/stores/undoStore').then(
            m => m.useUndoStore.getState().redo
          )
          await redo()
          return
        }
      }

      if (isInput) return

      // Layout edit mode owns selection shortcuts, even without a selected
      // code button. A retained timeline selection must stay untouched.
      if (useCodeWindowStore.getState().isEditMode) return

      // --- Selection Scope actions below ---

      const annotationStore = useAnnotationStore.getState()
      const selectedId = annotationStore.selectedAnnotationId
      const currentProject = useProjectStore.getState().currentProject

      if (!selectedId || !currentProject) return

      // Delete (Backspace / Delete)
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault()
        // Confirm? Maybe not for shortcut speed, or toast undoable.
        // Since we have Undo, we can skip confirm or make it soft.
        // Let's do direct delete with Toast "Deleted (Undo)"
        try {
          const deleted = await annotationStore.deleteAnnotation(
            currentProject.projectDir,
            selectedId
          )
          if (deleted) toast.success('Annotation Deleted')
        } catch (err) {
          logger.error('Failed to delete annotation', { error: err })
        }
      }

      const currentFrame = usePlaybackStore.getState().currentFrame
      const updateAnnotation = annotationStore.updateAnnotation

      // [ : Set Start
      if (e.key === '[') {
        e.preventDefault()
        try {
          const saved = await updateAnnotation(currentProject.projectDir, {
            id: selectedId,
            projectId: currentProject.id,
            startFrame: currentFrame,
            endFrame: null,
            label: null,
            notes: null,
          })
          if (saved) toast.success(`Set Start Frame: ${currentFrame}`)
          else toast.error(i18n.t('timeline.resize.saveFailed'))
        } catch (err) {
          logger.error('Failed to set start frame', { error: err })
        }
      }

      // ] : Set End
      if (e.key === ']') {
        e.preventDefault()
        try {
          const saved = await updateAnnotation(currentProject.projectDir, {
            id: selectedId,
            projectId: currentProject.id,
            startFrame: null,
            endFrame: currentFrame,
            label: null,
            notes: null,
          })
          if (saved) toast.success(`Set End Frame: ${currentFrame}`)
          else toast.error(i18n.t('timeline.resize.saveFailed'))
        } catch (err) {
          logger.error('Failed to set end frame', { error: err })
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])
}
