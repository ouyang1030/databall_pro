import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import { commands } from '@/lib/bindings'
import type { CodeButton, CodeWindowLayout } from '@/lib/bindings'
import i18n from '@/i18n/config'
import { logger } from '@/lib/logger'

/**
 * Labels a duplicated button. Re-copying an already-copied button re-uses the
 * one suffix rather than stacking `(copy) (copy) (copy)`.
 */
function copiedLabel(label: string): string {
  const suffix = i18n.t('codeWindow.copySuffix')
  return label.endsWith(suffix) ? label : `${label}${suffix}`
}

interface CodeWindowState {
  layout: CodeWindowLayout | null
  isEditMode: boolean
  selectedButtonId: string | null
  selectedButtonIds: string[]
  /** Button currently "recording" — toggled on, waiting for second click to set endFrame */
  pendingButtonId: string | null
  /** Annotation ID of the pending (in-progress) annotation */
  pendingAnnotationId: string | null
  isLoading: boolean
  isDirty: boolean
  /** Keyboard shortcut → button mapping (built from layout.buttons) */
  shortcuts: Record<string, CodeButton>
  /** In-memory clipboard for copy/paste of buttons */
  clipboard: CodeButton[]
}

interface CodeWindowActions {
  loadLayout: (projectPath: string) => Promise<void>
  saveLayout: (projectPath: string) => Promise<void>

  setEditMode: (edit: boolean) => void
  selectButton: (id: string | null) => void
  setSelectedButtonIds: (ids: string[]) => void

  addButton: (button: CodeButton) => void
  updateButton: (id: string, updates: Partial<CodeButton>) => void
  deleteButton: (id: string) => void
  deleteSelectedButtons: () => void
  duplicateButton: (id: string) => void
  copySelectedButtons: () => void
  pasteButtons: () => void

  setLayout: (layout: CodeWindowLayout) => void
  setPending: (buttonId: string | null, annotationId: string | null) => void
  clearPending: () => void
  markDirty: () => void
  mapShortcuts: () => void

  reset: () => void
}

const initialState: CodeWindowState = {
  layout: null,
  isEditMode: false,
  selectedButtonId: null,
  selectedButtonIds: [],
  pendingButtonId: null,
  pendingAnnotationId: null,
  isLoading: false,
  isDirty: false,
  shortcuts: {},
  clipboard: [],
}

export const useCodeWindowStore = create<CodeWindowState & CodeWindowActions>()(
  devtools(
    (set, get) => ({
      ...initialState,

      loadLayout: async projectPath => {
        set({ isLoading: true })
        try {
          const result = await commands.loadCodeWindowLayout(projectPath)
          if (result.status === 'ok') {
            set({ layout: result.data, isDirty: false })
            get().mapShortcuts()
            logger.info('Code window layout loaded', {
              buttons: result.data?.buttons.length ?? 0,
            })
          }
        } catch (e) {
          logger.error('Failed to load code window layout', { error: e })
        } finally {
          set({ isLoading: false })
        }
      },

      saveLayout: async projectPath => {
        const { layout, isDirty } = get()
        if (!layout || !isDirty) return

        try {
          const result = await commands.saveCodeWindowLayout(
            projectPath,
            layout
          )
          if (result.status === 'ok') {
            set({ isDirty: false })
            logger.debug('Code window layout saved')
          }
        } catch (e) {
          logger.error('Failed to save code window layout', { error: e })
        }
      },

      setEditMode: edit => {
        set({ isEditMode: edit, selectedButtonId: null, selectedButtonIds: [] })
      },

      selectButton: id => {
        set({
          selectedButtonId: id,
          selectedButtonIds: id ? [id] : [],
        })
      },

      setSelectedButtonIds: ids => {
        set({
          selectedButtonIds: ids,
          selectedButtonId: ids.length === 1 ? ids[0] : null,
        })
      },

      addButton: button => {
        const { layout } = get()
        const buttons = layout?.buttons ?? []
        set({
          layout: {
            version: layout?.version ?? '1.0',
            buttons: [...buttons, button],
          },
          isDirty: true,
        })
        get().mapShortcuts()
      },

      updateButton: (id, updates) => {
        const { layout } = get()
        if (!layout) return

        set({
          layout: {
            ...layout,
            buttons: layout.buttons.map(b =>
              b.id === id ? { ...b, ...updates } : b
            ),
          },
          isDirty: true,
        })
        if ('shortcut' in updates) get().mapShortcuts()
      },

      deleteButton: id => {
        const { layout, selectedButtonId, selectedButtonIds, pendingButtonId } =
          get()
        if (!layout) return

        set({
          layout: {
            ...layout,
            buttons: layout.buttons.filter(b => b.id !== id),
          },
          selectedButtonId: selectedButtonId === id ? null : selectedButtonId,
          selectedButtonIds: selectedButtonIds.filter(bid => bid !== id),
          pendingButtonId: pendingButtonId === id ? null : pendingButtonId,
          pendingAnnotationId:
            pendingButtonId === id ? null : get().pendingAnnotationId,
          isDirty: true,
        })
        get().mapShortcuts()
      },

      deleteSelectedButtons: () => {
        const { layout, selectedButtonIds, pendingButtonId } = get()
        if (!layout || selectedButtonIds.length === 0) return

        set({
          layout: {
            ...layout,
            buttons: layout.buttons.filter(
              b => !selectedButtonIds.includes(b.id)
            ),
          },
          selectedButtonId: null,
          selectedButtonIds: [],
          pendingButtonId: selectedButtonIds.includes(pendingButtonId ?? '')
            ? null
            : pendingButtonId,
          pendingAnnotationId: selectedButtonIds.includes(pendingButtonId ?? '')
            ? null
            : get().pendingAnnotationId,
          isDirty: true,
        })
        get().mapShortcuts()
      },

      duplicateButton: id => {
        const { layout } = get()
        if (!layout) return

        const original = layout.buttons.find(b => b.id === id)
        if (!original) return

        const newButton: CodeButton = {
          ...original,
          id: crypto.randomUUID(),
          x: Math.min(original.x + 3, 95),
          y: Math.min(original.y + 3, 95),
          label: copiedLabel(original.label),
        }

        set({
          layout: {
            ...layout,
            buttons: [...layout.buttons, newButton],
          },
          isDirty: true,
        })
        get().mapShortcuts()
      },

      copySelectedButtons: () => {
        const { layout, selectedButtonIds } = get()
        if (!layout || selectedButtonIds.length === 0) return
        const copied = layout.buttons.filter(b =>
          selectedButtonIds.includes(b.id)
        )
        set({ clipboard: copied })
        logger.debug('Code window buttons copied', {
          count: copied.length,
        })
      },

      pasteButtons: () => {
        const { layout, clipboard } = get()
        if (!layout || clipboard.length === 0) return

        const OFFSET = 3 // % offset so pasted buttons don't perfectly overlap
        const newButtons = clipboard.map(b => ({
          ...b,
          id: crypto.randomUUID(),
          x: Math.min(b.x + OFFSET, 100 - b.width),
          y: Math.min(b.y + OFFSET, 100 - b.height),
          label: copiedLabel(b.label),
        }))

        const newIds = newButtons.map(b => b.id)
        set({
          layout: {
            ...layout,
            buttons: [...layout.buttons, ...newButtons],
          },
          isDirty: true,
          selectedButtonId: newIds.length === 1 ? newIds[0] : null,
          selectedButtonIds: newIds,
        })
        get().mapShortcuts()
        logger.debug('Code window buttons pasted', {
          count: newButtons.length,
        })
      },

      setLayout: layout => {
        set({ layout, isDirty: true })
        get().mapShortcuts()
      },

      setPending: (buttonId, annotationId) => {
        set({ pendingButtonId: buttonId, pendingAnnotationId: annotationId })
      },

      clearPending: () => {
        set({ pendingButtonId: null, pendingAnnotationId: null })
      },

      markDirty: () => {
        set({ isDirty: true })
      },

      mapShortcuts: () => {
        const { layout } = get()
        const shortcuts: Record<string, CodeButton> = {}
        if (layout) {
          for (const button of layout.buttons) {
            if (button.shortcut && button.buttonType !== 'text') {
              shortcuts[button.shortcut.toLowerCase()] = button
            }
          }
        }
        set({ shortcuts })
        logger.debug('Code window shortcuts mapped', {
          count: Object.keys(shortcuts).length,
        })
      },

      reset: () => {
        set(initialState)
      },
    }),
    { name: 'code-window-store' }
  )
)
