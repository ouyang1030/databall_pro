import { create } from 'zustand'
import { devtools } from 'zustand/middleware'

import { colorWithAlpha } from '../lib/hexColor'
import type {
  ArrowEffect,
  ArrowStyle,
  Vec2Norm,
  VfxEffect,
  VfxToolKind,
  ZoneEffect,
} from '../types'

/**
 * In-flight arrow being dragged. Stored separately from `effects` so we can
 * render a live preview without committing a half-finished arrow on every
 * mousemove.
 */
/**
 * Generic 2-point in-flight preview. Used by Arrow, Line and DistanceLine
 * — the canvas reads `kind` to decide which drawer to call for the
 * dashed preview overlay. Kept as one shape so we don't carry three
 * parallel preview slots through the store.
 */
export interface TwoPointPreview {
  kind: 'arrow' | 'line' | 'distanceLine' | 'arrow3d'
  start: Vec2Norm
  end: Vec2Norm
}

/** Legacy alias — Arrow-only callers (e.g. `makeArrowFromPreview`) still
 *  take this narrower type. */
export type ArrowPreview = TwoPointPreview & { kind: 'arrow' }

/**
 * In-progress polygon being clicked out. `cursor` is the live mouse position
 * for the dashed "next-segment" preview line; null when the pointer is
 * outside the canvas.
 */
export interface ZoneDraft {
  points: Vec2Norm[]
  cursor: Vec2Norm | null
}

/** Snapshot used by the undo/redo history stack. We only persist what the
 *  user can meaningfully revert — effects + selected id. Tool mode / preview
 *  / zoneDraft / defaults are *not* historised: a user pressing ⌘Z expects
 *  to undo a "I dropped a halo there" gesture, not "I clicked the arrow
 *  tool". Keep snapshots cheap. */
interface HistorySnapshot {
  effects: VfxEffect[]
  selectedEffectId: string | null
}

interface VfxState {
  effects: VfxEffect[]
  selectedTool: VfxToolKind
  /** Currently highlighted effect for inspection / edit / delete. */
  selectedEffectId: string | null
  preview: TwoPointPreview | null
  zoneDraft: ZoneDraft | null
  /** Past states (most recent at the end). undo() pops from here. */
  past: HistorySnapshot[]
  /** Future states (for redo after undo). redo() pops from here. */
  future: HistorySnapshot[]
  /**
   * Defaults applied to newly-created effects.  Grouped by kind so that
   * adding tool-specific knobs (e.g. arrow tip size, zone stroke style)
   * scales without flattening the store's top level.  The shared
   * `color` lives at the top of the bag because most effect kinds read
   * the same colour palette via {@link colorWithAlpha}.
   */
  defaults: VfxDefaults
}

export interface VfxDefaults {
  /** Shared base colour, stored as `#rrggbb` so it can be re-tinted
   *  via {@link colorWithAlpha} per effect kind. amber-300 by default. */
  color: string
  arrow: {
    /** Stroke width in CSS pixels. */
    width: number
    /** Style preset for newly drawn arrows. */
    style: ArrowStyle
  }
  text: {
    /** Font size in CSS pixels. */
    fontSize: number
  }
  zone: {
    /** Fill alpha (0–1). Stroke always uses opaque `color`. */
    fillAlpha: number
  }
  magnifier: {
    /** Circle radius as a fraction of overlay `min(w,h)`. */
    radius: number
    /** Source-pixel multiplier. `2` = double size. */
    zoom: number
  }
  arrow3d: {
    /** Carpet-arrow shaft width in pitch metres. */
    shaftWidthM: number
  }
}

const MAX_HISTORY = 50

interface VfxActions {
  setTool: (tool: VfxToolKind) => void
  /** Replace the effects list wholesale. Used by the persistence hook to
   *  hydrate from SQLite on clip change, and during sync-skip transitions.
   *  Resets history — switching clips shouldn't let you ⌘Z into another
   *  clip's state. */
  setEffects: (effects: VfxEffect[]) => void
  addEffect: (effect: VfxEffect) => void
  removeEffect: (id: string) => void
  clearAll: () => void
  selectEffect: (id: string | null) => void
  /** Patch a specific effect by id; ignored if id missing or kind mismatches.
   *  NOT historised — slider drags fire dozens of these per second and would
   *  spam the undo stack. Use the start/commit pattern if a future caller
   *  wants undoable property edits. */
  updateEffect: <K extends VfxEffect['kind']>(
    id: string,
    patch: Partial<Extract<VfxEffect, { kind: K }>>
  ) => void
  setPreview: (preview: TwoPointPreview | null) => void
  startZone: () => void
  addZonePoint: (point: Vec2Norm) => void
  setZoneCursor: (cursor: Vec2Norm | null) => void
  commitZone: () => void
  cancelZone: () => void
  setDefaultColor: (color: string) => void
  setDefaultArrowWidth: (width: number) => void
  setDefaultArrowStyle: (style: ArrowStyle) => void
  setDefaultTextSize: (size: number) => void
  setDefaultZoneFillAlpha: (alpha: number) => void
  /** Pop one snapshot from `past`, apply it, push the current state to
   *  `future`. Selectors `canUndo`/`canRedo` gate the UI buttons. */
  undo: () => void
  redo: () => void
}

const initialState: VfxState = {
  effects: [],
  selectedTool: 'none',
  selectedEffectId: null,
  preview: null,
  zoneDraft: null,
  past: [],
  future: [],
  defaults: {
    color: '#facc15',
    arrow: { width: 3, style: 'straight' },
    text: { fontSize: 18 },
    zone: { fillAlpha: 0.25 },
    magnifier: { radius: 0.12, zoom: 2 },
    arrow3d: { shaftWidthM: 0.6 },
  },
}

/** Push the current (effects, selectedEffectId) onto `past`, drop forward
 *  history (the classic "branch redo" model), cap at MAX_HISTORY. */
function pushHistory(
  state: Pick<VfxState, 'effects' | 'selectedEffectId' | 'past'>
): Pick<VfxState, 'past' | 'future'> {
  const snapshot: HistorySnapshot = {
    effects: state.effects,
    selectedEffectId: state.selectedEffectId,
  }
  const next = [...state.past, snapshot]
  if (next.length > MAX_HISTORY) next.shift()
  return { past: next, future: [] }
}

export const useVfxStore = create<VfxState & VfxActions>()(
  devtools(
    set => ({
      ...initialState,
      setTool: tool =>
        set(s => ({
          selectedTool: tool,
          // Cancel any in-progress zone when leaving zone mode.
          zoneDraft: tool === 'zone' ? s.zoneDraft : null,
          // Drop a stale selection when leaving select mode so the highlight
          // doesn't linger after the toolbar context changes.
          selectedEffectId: tool === 'select' ? s.selectedEffectId : null,
        })),
      setEffects: effects =>
        // Switching clips wipes history — undo across clips would be very
        // surprising. See JSDoc on setEffects in the actions interface.
        set({ effects, selectedEffectId: null, past: [], future: [] }),
      addEffect: effect =>
        set(s => ({
          effects: [...s.effects, effect],
          ...pushHistory(s),
        })),
      removeEffect: id =>
        set(s => ({
          effects: s.effects.filter(e => e.id !== id),
          selectedEffectId:
            s.selectedEffectId === id ? null : s.selectedEffectId,
          ...pushHistory(s),
        })),
      clearAll: () =>
        set(s => ({
          effects: [],
          preview: null,
          zoneDraft: null,
          selectedEffectId: null,
          ...pushHistory(s),
        })),
      selectEffect: id => set({ selectedEffectId: id }),
      updateEffect: (id, patch) =>
        set(s => ({
          effects: s.effects.map(e =>
            e.id === id ? ({ ...e, ...patch } as VfxEffect) : e
          ),
        })),
      setPreview: preview => set({ preview }),
      startZone: () => set({ zoneDraft: { points: [], cursor: null } }),
      addZonePoint: point =>
        set(s => ({
          zoneDraft: s.zoneDraft
            ? { ...s.zoneDraft, points: [...s.zoneDraft.points, point] }
            : { points: [point], cursor: point },
        })),
      setZoneCursor: cursor =>
        set(s => (s.zoneDraft ? { zoneDraft: { ...s.zoneDraft, cursor } } : s)),
      commitZone: () =>
        set(s => {
          if (!s.zoneDraft || s.zoneDraft.points.length < 3) return s
          const zone: ZoneEffect = {
            id: crypto.randomUUID(),
            kind: 'zone',
            points: [...s.zoneDraft.points],
            fill: colorWithAlpha(s.defaults.color, s.defaults.zone.fillAlpha),
            stroke: colorWithAlpha(s.defaults.color, 0.95),
            strokeWidth: 2,
          }
          return {
            effects: [...s.effects, zone],
            zoneDraft: null,
            ...pushHistory(s),
          }
        }),
      cancelZone: () => set({ zoneDraft: null }),
      setDefaultColor: color =>
        set(s => ({ defaults: { ...s.defaults, color } })),
      setDefaultArrowWidth: width =>
        set(s => ({
          defaults: { ...s.defaults, arrow: { ...s.defaults.arrow, width } },
        })),
      setDefaultArrowStyle: style =>
        set(s => ({
          defaults: { ...s.defaults, arrow: { ...s.defaults.arrow, style } },
        })),
      setDefaultTextSize: fontSize =>
        set(s => ({
          defaults: { ...s.defaults, text: { ...s.defaults.text, fontSize } },
        })),
      setDefaultZoneFillAlpha: alpha =>
        set(s => ({
          defaults: {
            ...s.defaults,
            zone: {
              ...s.defaults.zone,
              fillAlpha: Math.max(0, Math.min(1, alpha)),
            },
          },
        })),
      undo: () =>
        set(s => {
          const prev = s.past.at(-1)
          if (!prev) return s
          const currentSnapshot: HistorySnapshot = {
            effects: s.effects,
            selectedEffectId: s.selectedEffectId,
          }
          return {
            effects: prev.effects,
            selectedEffectId: prev.selectedEffectId,
            past: s.past.slice(0, -1),
            future: [...s.future, currentSnapshot],
          }
        }),
      redo: () =>
        set(s => {
          const next = s.future.at(-1)
          if (!next) return s
          const currentSnapshot: HistorySnapshot = {
            effects: s.effects,
            selectedEffectId: s.selectedEffectId,
          }
          return {
            effects: next.effects,
            selectedEffectId: next.selectedEffectId,
            past: [...s.past, currentSnapshot],
            future: s.future.slice(0, -1),
          }
        }),
    }),
    { name: 'vfxStore' }
  )
)

/** Construct an ArrowEffect using current store defaults. */
export function makeArrowFromPreview(preview: ArrowPreview): ArrowEffect {
  const { defaults } = useVfxStore.getState()
  return {
    id: crypto.randomUUID(),
    kind: 'arrow',
    start: preview.start,
    end: preview.end,
    color: colorWithAlpha(defaults.color, 0.95),
    width: defaults.arrow.width,
    style: defaults.arrow.style,
  }
}

// Re-export so existing call sites that import `colorWithAlpha` from
// the store keep working.  The implementation lives in `../lib/hexColor`
// alongside the other hex helpers; this keeps a single source of truth
// and gives callers `#rgb` shorthand support for free.
export { colorWithAlpha }
