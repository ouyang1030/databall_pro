import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { codeButtonTag } from '../utils/annotationTag'
import { isQualifierButton } from '../utils/qualifiers'
import { isTeamButton } from '../utils/annotationTeam'
import {
  triggerCodeButton,
  triggerQualifierButton,
  triggerTeamButton,
} from '@/features/codewindow/utils/triggerCodeButton'
import { useEffect } from 'react'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { toast } from 'sonner'

export function useAnnotationShortcuts() {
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
        document.querySelector(
          '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
        )
      ) {
        return
      }

      if (e.repeat || e.isComposing) return
      // Session controls take precedence over a tag bound to Enter or Escape.
      if (
        useAnnotationRetagStore.getState().session &&
        (e.key === 'Enter' || e.key === 'Escape')
      )
        return

      const codeWindowStore = useCodeWindowStore.getState()
      if (codeWindowStore.isEditMode) return
      const shortcuts = codeWindowStore.shortcuts
      const layout = codeWindowStore.layout

      const currentProject = useProjectStore.getState().currentProject

      if (!currentProject || !layout) return

      const key = e.key.toLowerCase()
      const button = shortcuts[key]

      if (button && isQualifierButton(button)) {
        e.preventDefault()
        // Feedback comes from the button highlight, or a toast without a target.
        await triggerQualifierButton(button.id)
        return
      }

      if (button && isTeamButton(button)) {
        e.preventDefault()
        await triggerTeamButton(button.id)
        return
      }

      if (button && codeButtonTag(button)) {
        e.preventDefault()
        // One recording toggle for keys and clicks: a recording started either
        // way can be ended either way, and the button shows it meanwhile.
        const outcome = await triggerCodeButton(button.id)
        if (outcome === 'failed') {
          toast.error('Failed to add annotation')
        } else if (outcome?.kind === 'ended') {
          toast.success(`Annotation Closed`, {
            description: `${outcome.annotation.label} ended at frame ${outcome.annotation.endFrame}`,
          })
        } else if (outcome?.kind === 'started') {
          toast.success(`Annotation Added`, {
            description: `${button.label} at frame ${outcome.annotation.startFrame}`,
          })
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])
}
