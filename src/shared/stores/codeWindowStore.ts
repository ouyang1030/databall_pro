import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import { commands } from '@/lib/bindings'
import type { CodeButton, CodeWindowLayout } from '@/lib/bindings'
import { logger } from '@/lib/logger'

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
          label: `${original.label} (copy)`,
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
