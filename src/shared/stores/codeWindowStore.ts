import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import { commands } from '@/lib/bindings'
import type {
  CodeButton,
  CodeWindowLayout,
  Qualifier,
  TeamSide,
} from '@/lib/bindings'
import i18n from '@/i18n/config'
import { logger } from '@/lib/logger'
import { isTagButton } from '@/features/annotation/utils/annotationTag'
import {
  containsQualifierSeparator,
  containsTagSeparator,
  QUALIFIER_SEPARATOR,
  TAG_SEPARATOR,
} from '@/lib/tag-separator'
import {
  buttonQualifier,
  isQualifierButton,
} from '@/features/annotation/utils/qualifiers'
import { captureProjectGuard } from './projectStore'

let loadRequest = 0
const saveChains = new Map<string, Promise<void>>()

/**
 * Labels a duplicated button. Re-copying an already-copied button re-uses the
 * one suffix rather than stacking `(copy) (copy) (copy)`.
 */
function copiedLabel(label: string): string {
  const suffix = i18n.t('codeWindow.copySuffix')
  return label.endsWith(suffix) ? label : `${label}${suffix}`
}

/** Layout snapshots kept for undo/redo, matching `vfxStore`'s depth. */
const MAX_HISTORY = 50

/** One point in the layout's history. `null` is a real value here — it is the
 *  state of a project whose layout has not loaded yet. */
type LayoutSnapshot = CodeWindowLayout | null

function appendSnapshot(
  past: readonly LayoutSnapshot[],
  snapshot: LayoutSnapshot
): LayoutSnapshot[] {
  const next = [...past, snapshot]
  if (next.length > MAX_HISTORY) next.shift()
  return next
}

/**
 * History fields for one discrete edit: remember the layout as it was and drop
 * the redo branch. Inside a gesture the single history write is deferred to
 * `commitGesture`, so a drag is one undo step rather than one per pointer move.
 */
function historyForMutation(
  state: Pick<CodeWindowState, 'layout' | 'past' | 'gestureSnapshot'>
): Partial<Pick<CodeWindowState, 'past' | 'future'>> {
  if (state.gestureSnapshot) return {}
  return { past: appendSnapshot(state.past, state.layout), future: [] }
}

/** Drop selected ids that the restored layout no longer contains. */
function pruneSelection(
  layout: LayoutSnapshot,
  selectedButtonId: string | null,
  selectedButtonIds: string[]
): Pick<CodeWindowState, 'selectedButtonId' | 'selectedButtonIds'> {
  const live = new Set((layout?.buttons ?? []).map(b => b.id))
  const ids = selectedButtonIds.filter(id => live.has(id))
  return {
    selectedButtonId:
      selectedButtonId && live.has(selectedButtonId) ? selectedButtonId : null,
    selectedButtonIds: ids,
  }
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
  /** The annotation a code button last started or ended since the project
   *  was opened: a qualifier button's target when nothing is recording or
   *  selected. */
  lastRecordedAnnotationId: string | null
  /** The qualifiers of the annotation a qualifier button would act on now,
   *  or null without one. Kept by the main window and mirrored into the
   *  independent window, so both highlight the same qualifier buttons. */
  targetQualifiers: Qualifier[] | null
  /** That annotation's team, or null when it has none or there is no
   *  target: the team button of that team is lit. Kept like targetQualifiers. */
  targetTeam: TeamSide | null
  /** That annotation's category, subcategory and label, or null without
   *  one: linked qualifier buttons show by them. Kept like targetQualifiers. */
  targetCodes: string[] | null
  isLoading: boolean
  isDirty: boolean
  /** Keyboard shortcut → button mapping (built from layout.buttons) */
  shortcuts: Record<string, CodeButton>
  /** Shortcut keys claimed by more than one button. Only one of them can
   *  ever fire, so the rest are dead bindings the user has to be told about
   *  — templates and imported schemes arrive with these already in them. */
  duplicateShortcuts: string[]
  /** In-memory clipboard for copy/paste of buttons */
  clipboard: CodeButton[]
  /** Past layouts (most recent at the end). `undo` pops from here. */
  past: LayoutSnapshot[]
  /** Layouts undone and still reachable by `redo`. */
  future: LayoutSnapshot[]
  /** Pre-edit layout captured for one continuous gesture. */
  gestureSnapshot: { layout: LayoutSnapshot } | null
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
  /** Move the selection by (dx, dy) percent as one block, stopping at the
   *  canvas edge. `continuing` folds the move into the previous undo step, so
   *  holding an arrow key undoes in one go. */
  nudgeSelectedButtons: (dx: number, dy: number, continuing?: boolean) => void
  duplicateButton: (id: string) => void
  copySelectedButtons: () => void
  pasteButtons: () => void

  setLayout: (layout: CodeWindowLayout) => void
  setPending: (buttonId: string | null, annotationId: string | null) => void
  clearPending: () => void
  setLastRecorded: (annotationId: string | null) => void
  setTargetQualifiers: (qualifiers: Qualifier[] | null) => void
  setTargetTeam: (team: TeamSide | null) => void
  setTargetCodes: (codes: string[] | null) => void
  /** Make a named qualifier group single or multiple choice, for all of its
   *  buttons at once. One layout undo step. */
  setQualifierGroupSingle: (name: string, single: boolean) => void
  markDirty: () => void
  mapShortcuts: () => void

  /** Open a gesture: every edit until `commitGesture` collapses into one
   *  undo step. Nesting is ignored — the outermost gesture wins. */
  beginGesture: () => void
  /** Close the open gesture, recording one history entry if it changed
   *  anything. */
  commitGesture: () => void
  undo: () => void
  redo: () => void

  reset: () => void
}

const initialState: CodeWindowState = {
  layout: null,
  isEditMode: false,
  selectedButtonId: null,
  selectedButtonIds: [],
  pendingButtonId: null,
  pendingAnnotationId: null,
  lastRecordedAnnotationId: null,
  targetQualifiers: null,
  targetTeam: null,
  targetCodes: null,
  isLoading: false,
  isDirty: false,
  shortcuts: {},
  duplicateShortcuts: [],
  clipboard: [],
  past: [],
  future: [],
  gestureSnapshot: null,
}

export const useCodeWindowStore = create<CodeWindowState & CodeWindowActions>()(
  devtools(
    (set, get) => ({
      ...initialState,

      loadLayout: async projectPath => {
        const request = ++loadRequest
        const inProject = captureProjectGuard()
        const layoutBefore = get().layout
        const isCurrent = () => request === loadRequest && inProject()
        set({ isLoading: true })
        try {
          const result = await commands.loadCodeWindowLayout(projectPath)
          if (!isCurrent() || get().layout !== layoutBefore) return
          if (result.status === 'error') {
            throw new Error(result.error.message)
          }
          set({
            layout: result.data,
            isDirty: false,
            past: [],
            future: [],
            gestureSnapshot: null,
          })
          get().mapShortcuts()
          logger.info('Code window layout loaded', {
            buttons: result.data?.buttons.length ?? 0,
          })
        } finally {
          if (isCurrent()) set({ isLoading: false })
        }
      },

      saveLayout: async projectPath => {
        const { layout, isDirty } = get()
        if (!layout || !isDirty) return
        // The backend refuses the same layout; say which button, localized,
        // instead of surfacing its English validation message.
        const invalid = layout.buttons.find(b =>
          b.buttonType === 'qualifier'
            ? [b.label, b.qualifierGroup].some(containsQualifierSeparator)
            : isTagButton(b) &&
              [b.label, b.category, b.subcategory].some(containsTagSeparator)
        )
        if (invalid) {
          // Only a qualifier is refused for "|" as well.
          const separator =
            invalid.buttonType === 'qualifier' &&
            ![invalid.label, invalid.qualifierGroup].some(containsTagSeparator)
              ? QUALIFIER_SEPARATOR
              : TAG_SEPARATOR
          throw new Error(
            i18n.t('codeWindow.tagSeparatorSave', {
              label: invalid.label,
              separator,
            })
          )
        }
        const inProject = captureProjectGuard()
        // A group no qualifier button uses any more keeps no setting on disk.
        const used = new Set(
          layout.buttons
            .filter(isQualifierButton)
            .map(b => buttonQualifier(b).group)
        )
        const kept = layout.qualifierGroups?.filter(g => used.has(g.name))
        const toSave: CodeWindowLayout =
          kept && kept.length !== layout.qualifierGroups?.length
            ? { ...layout, qualifierGroups: kept }
            : layout

        // Preserve invocation order for this project. A second debounce can
        // fire while the first IPC is still writing; without a chain, the
        // older call may finish last and replace the newer layout on disk.
        const previous = saveChains.get(projectPath) ?? Promise.resolve()
        const pending = previous
          .catch(() => undefined)
          .then(async () => {
            const result = await commands.saveCodeWindowLayout(
              projectPath,
              toSave
            )
            if (result.status === 'error') {
              throw new Error(result.error.message)
            }
            if (get().layout !== layout || !inProject()) return
            set({ isDirty: false })
            logger.debug('Code window layout saved')
          })
        saveChains.set(projectPath, pending)
        try {
          await pending
        } finally {
          if (saveChains.get(projectPath) === pending) {
            saveChains.delete(projectPath)
          }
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
          ...historyForMutation(get()),
          layout: {
            ...layout,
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
          ...historyForMutation(get()),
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
          ...historyForMutation(get()),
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
          ...historyForMutation(get()),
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

      nudgeSelectedButtons: (dx, dy, continuing = false) => {
        const { layout, selectedButtonIds } = get()
        if (!layout) return
        const selected = layout.buttons.filter(b =>
          selectedButtonIds.includes(b.id)
        )
        if (selected.length === 0) return

        // Clamp the block, not each button, so the selection keeps its shape.
        const clamp = (d: number, low: number, high: number) =>
          Math.max(Math.min(0, low), Math.min(Math.max(0, high), d))
        const moveX = clamp(
          dx,
          -Math.min(...selected.map(b => b.x)),
          100 - Math.max(...selected.map(b => b.x + b.width))
        )
        const moveY = clamp(
          dy,
          -Math.min(...selected.map(b => b.y)),
          100 - Math.max(...selected.map(b => b.y + b.height))
        )
        if (moveX === 0 && moveY === 0) return

        set({
          ...(continuing ? {} : historyForMutation(get())),
          layout: {
            ...layout,
            buttons: layout.buttons.map(b =>
              selectedButtonIds.includes(b.id)
                ? { ...b, x: b.x + moveX, y: b.y + moveY }
                : b
            ),
          },
          isDirty: true,
        })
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
          ...historyForMutation(get()),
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
          ...historyForMutation(get()),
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
        // Loading a template or an imported scheme replaces everything, so the
        // steps that built the old layout no longer describe anything the user
        // can reach. Keep exactly one: back out of the load itself.
        set({
          layout,
          isDirty: true,
          past: [get().layout],
          future: [],
          gestureSnapshot: null,
        })
        get().mapShortcuts()
      },

      setPending: (buttonId, annotationId) => {
        set({ pendingButtonId: buttonId, pendingAnnotationId: annotationId })
      },

      clearPending: () => {
        set({ pendingButtonId: null, pendingAnnotationId: null })
      },

      setLastRecorded: annotationId => {
        set({ lastRecordedAnnotationId: annotationId })
      },

      setQualifierGroupSingle: (name, single) => {
        const { layout } = get()
        const group = name.trim()
        if (!layout || !group) return
        const others = (layout.qualifierGroups ?? []).filter(
          g => g.name !== group
        )
        set({
          ...historyForMutation(get()),
          layout: {
            ...layout,
            qualifierGroups: single
              ? [...others, { name: group, single }]
              : others,
          },
          isDirty: true,
        })
      },

      setTargetQualifiers: qualifiers => {
        // Unchanged values must not notify: the main window recomputes on
        // every store change, and its subscribers republish snapshots.
        if (
          JSON.stringify(qualifiers) === JSON.stringify(get().targetQualifiers)
        )
          return
        set({ targetQualifiers: qualifiers })
      },

      setTargetTeam: team => {
        if (team !== get().targetTeam) set({ targetTeam: team })
      },

      setTargetCodes: codes => {
        if (JSON.stringify(codes) === JSON.stringify(get().targetCodes)) return
        set({ targetCodes: codes })
      },

      markDirty: () => {
        set({ isDirty: true })
      },

      mapShortcuts: () => {
        const { layout } = get()
        const shortcuts: Record<string, CodeButton> = {}
        const claimed = new Set<string>()
        const duplicates = new Set<string>()
        if (layout) {
          for (const button of layout.buttons) {
            if (button.shortcut && button.buttonType !== 'text') {
              const key = button.shortcut.toLowerCase()
              // Later buttons keep winning the binding, as they always have;
              // the clash is now reported rather than swallowed.
              if (claimed.has(key)) duplicates.add(key)
              claimed.add(key)
              shortcuts[key] = button
            }
          }
        }
        // Reuse the previous array when the set of clashes is unchanged —
        // every CodeButton subscribes to this, and a fresh array on each
        // remap re-renders all of them for nothing.
        const previous = get().duplicateShortcuts
        const next = [...duplicates]
        const duplicateShortcuts =
          previous.length === next.length &&
          next.every(key => previous.includes(key))
            ? previous
            : next
        set({ shortcuts, duplicateShortcuts })
        if (duplicateShortcuts.length > 0) {
          logger.warn('Code window shortcuts claimed by several buttons', {
            keys: duplicateShortcuts,
          })
        }
        logger.debug('Code window shortcuts mapped', {
          count: Object.keys(shortcuts).length,
        })
      },

      beginGesture: () => {
        if (get().gestureSnapshot) return
        set({ gestureSnapshot: { layout: get().layout } })
      },

      commitGesture: () => {
        const { gestureSnapshot, layout, past } = get()
        if (!gestureSnapshot) return
        if (gestureSnapshot.layout === layout) {
          set({ gestureSnapshot: null })
          return
        }
        set({
          gestureSnapshot: null,
          past: appendSnapshot(past, gestureSnapshot.layout),
          future: [],
        })
      },

      undo: () => {
        const {
          gestureSnapshot,
          layout,
          past,
          future,
          selectedButtonId,
          selectedButtonIds,
        } = get()

        // A gesture still open has not been recorded yet; undoing it means
        // abandoning the gesture rather than reaching further back.
        if (gestureSnapshot) {
          set({
            layout: gestureSnapshot.layout,
            gestureSnapshot: null,
            isDirty: true,
            ...pruneSelection(
              gestureSnapshot.layout,
              selectedButtonId,
              selectedButtonIds
            ),
          })
          get().mapShortcuts()
          return
        }

        if (past.length === 0) return
        const previous = past[past.length - 1] ?? null
        set({
          layout: previous,
          past: past.slice(0, -1),
          future: [...future, layout],
          isDirty: true,
          ...pruneSelection(previous, selectedButtonId, selectedButtonIds),
        })
        get().mapShortcuts()
      },

      redo: () => {
        const {
          gestureSnapshot,
          layout,
          past,
          future,
          selectedButtonId,
          selectedButtonIds,
        } = get()
        if (gestureSnapshot || future.length === 0) return

        const next = future[future.length - 1] ?? null
        set({
          layout: next,
          past: appendSnapshot(past, layout),
          future: future.slice(0, -1),
          isDirty: true,
          ...pruneSelection(next, selectedButtonId, selectedButtonIds),
        })
        get().mapShortcuts()
      },

      reset: () => {
        loadRequest++
        set(initialState)
      },
    }),
    { name: 'code-window-store' }
  )
)

/** Edit mode with a selection: the arrow keys nudge the selected layout items,
 *  so the frame-step handlers must leave them alone. */
export function layoutOwnsArrowKeys(): boolean {
  const { isEditMode, selectedButtonIds } = useCodeWindowStore.getState()
  return isEditMode && selectedButtonIds.length > 0
}
