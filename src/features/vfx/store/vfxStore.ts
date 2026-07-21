import { create } from 'zustand'
import { devtools } from 'zustand/middleware'

import { colorWithAlpha } from '../lib/hexColor'
import { DEFAULT_ARROW_WIDTH } from '../lib/arrowStyle'
import { translateEffect } from '../lib/moveEffect'
import { holdAtSourceMs, normalizeHolds } from '../lib/presentationTime'
import type {
  ArrowEffect,
  ArrowHead,
  FormationAreaEffect,
  HoldSegment,
  LinkedRingNode,
  LinkedRingsEffect,
  ShineSpec,
  Vec2Norm,
  VfxEffect,
  VfxToolKind,
  VisionConeEffect,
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
  kind:
    | 'arrow'
    | 'line'
    | 'distanceLine'
    | 'arrow3d'
    | 'arc3d'
    | 'carpetRect'
    | 'terrainLine'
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

/** In-progress "linked rings" chain: each click appends a node (a clicked
 *  player → bound, empty grass → static), Enter commits (≥2 nodes). */
export interface LinkedRingsDraft {
  nodes: LinkedRingNode[]
  cursor: Vec2Norm | null
}

/** Snapshot used by the undo/redo history stack. We only persist what the
 *  user can meaningfully revert — effects + holds + selected id. Tool mode /
 *  preview / zoneDraft / defaults are *not* historised: a user pressing ⌘Z
 *  expects to undo a "I dropped a halo there" gesture, not "I clicked the
 *  arrow tool". Keep snapshots cheap. */
interface HistorySnapshot {
  effects: VfxEffect[]
  holds: HoldSegment[]
  selectedEffectId: string | null
}

interface VfxState {
  effects: VfxEffect[]
  /** Freeze-frame hold segments for the open clip, sorted by sourceMs.
   *  Created implicitly by drawing while paused; hydrated with the effects
   *  by the persistence hook. */
  holds: HoldSegment[]
  /** Which arrow shape the `arrow` tool will draw next — 'straight' or
   *  'dribble'. Set by the toolbar arrow tiles; selects which per-shape
   *  default bag {@link makeArrowFromPreview} reads. Session state, not
   *  persisted, not historised. (Lob is its own `arc3d` tool.) */
  activeArrowShape: 'straight' | 'dribble'
  selectedTool: VfxToolKind
  /** Currently highlighted effect for inspection / edit / delete. */
  selectedEffectId: string | null
  /** Up to two player `trackId`s pinned (via the select tool) for a persistent
   *  inter-player distance line; when exactly two are set and both are on
   *  screen, that pair overrides the automatic closest-pair overlay. Session
   *  state — not historised, not persisted. */
  pinnedTrackIds: number[]
  /** While the man-mark tool is active: the defender's `trackId` after the first
   *  click, awaiting the attacker click. null = no pick in progress. Session
   *  state — cleared on tool change / clip switch. */
  manMarkPendingDefenderId: number | null
  preview: TwoPointPreview | null
  zoneDraft: ZoneDraft | null
  linkedRingsDraft: LinkedRingsDraft | null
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

/** The three arrow shapes, each with its own remembered look. */
export type ArrowShapeKey = 'straight' | 'dribble' | 'lob'

/** Per-shape "recent preferences" for an arrow tool — each of the three
 *  arrow tiles remembers its own colour / width / head / dash independently,
 *  so tweaking the lob doesn't change the straight arrow and vice-versa. */
export interface ArrowShapeDefaults {
  /** Base colour as `#rrggbb`, re-tinted via {@link colorWithAlpha}. */
  color: string
  /** Stroke width in CSS pixels (one of the thin/medium/thick presets). */
  width: number
  /** Arrowhead placement (single / none). */
  head: ArrowHead
  /** Dashed shaft. */
  dashed: boolean
  /** Animated flow marker for new arrows of this shape; null = off. */
  shine: ShineSpec | null
}

export interface VfxDefaults {
  /** Shared base colour for the tools that don't own a per-kind colour bag —
   *  text / line / magnifier / linkedRings / distanceLine — stored as
   *  `#rrggbb`. Arrow tools and the five `shapes` tools each keep their own
   *  colour in their per-kind bags below. */
  color: string
  /** Per-shape arrow preferences — see {@link ArrowShapeDefaults}. */
  straight: ArrowShapeDefaults
  dribble: ArrowShapeDefaults
  lob: ArrowShapeDefaults
  freeForm: {
    /** Stroke colour stored independently from the arrow tools. */
    color: string
    /** Stroke width in CSS pixels. */
    width: number
  }
  timer: {
    /** Stopwatch label colour. */
    color: string
    /** Stopwatch label size in CSS pixels. */
    fontSize: number
  }
  text: {
    /** Font size in CSS pixels. */
    fontSize: number
  }
  zone: {
    /** Base `#rrggbb` colour — stroke opaque, fill re-tinted by `fillAlpha`. */
    color: string
    /** Fill alpha (0–1). Stroke always uses the opaque colour. */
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
  arc3d: {
    /** Parabola peak height above the pitch, in metres. */
    arcHeightM: number
  }
  carpetRect: {
    /** Base `#rrggbb` colour — stroke opaque, fill re-tinted by `fillAlpha`. */
    color: string
    /** Fill alpha (0–1); stroke uses the opaque colour. */
    fillAlpha: number
  }
  formationArea: {
    /** Base `#rrggbb` colour — ring/line opaque, fill re-tinted by `fillAlpha`. */
    color: string
    /** Fill alpha (0–1) of the enclosed polygon. */
    fillAlpha: number
  }
  terrainLine: {
    /** Line `#rrggbb` colour. */
    color: string
    /** Line stroke width in CSS pixels. */
    width: number
  }
  visionCone: {
    /** Edge-line + fill `#rrggbb` colour. */
    color: string
  }
  spotlight: {
    /** Ring / glow style for a new player spotlight. */
    variant: 'ring' | 'beam'
    /** Ring radius in pitch metres (perspective-projected when calibrated). */
    radiusM: number
  }
  linkedRings: {
    /** Per-node ring radius in pitch metres. */
    radiusM: number
  }
  /** Duration of an implicitly created freeze-frame hold, in presentation
   *  ms. Applied when drawing while paused spawns a new hold. */
  defaultHoldMs: number
}

const MAX_HISTORY = 50

/** Clamp a fill-opacity to the valid [0,1] range. */
const clamp01 = (v: number): number => Math.max(0, Math.min(1, v))

/** Merge a `{ fillAlpha?, ... }` patch, clamping `fillAlpha` when present so a
 *  bad slider value can never persist an out-of-range opacity. */
function mergeFill<T extends { fillAlpha: number }>(
  prev: T,
  patch: Partial<T>
): T {
  const next = { ...prev, ...patch }
  if (patch.fillAlpha !== undefined) next.fillAlpha = clamp01(patch.fillAlpha)
  return next
}

interface VfxActions {
  setTool: (tool: VfxToolKind) => void
  /** Replace the effects list wholesale. Used by the persistence hook to
   *  hydrate from SQLite on clip change, and during sync-skip transitions.
   *  Resets history — switching clips shouldn't let you ⌘Z into another
   *  clip's state. */
  setEffects: (effects: VfxEffect[]) => void
  /** Hydrate hold segments from persistence. NOT historised — it runs right
   *  after `setEffects` on clip load and must not create an undo step. */
  setHolds: (holds: HoldSegment[]) => void
  /**
   * Commit an effect. With `holdAtMs` set (the paused frame's source ms,
   * snapped to a frame PTS), the effect joins the existing hold at that
   * frame or spawns a new one of `defaults.defaultHoldMs` — effect + hold
   * land in ONE history snapshot so a single ⌘Z reverts the whole gesture.
   */
  addEffect: (effect: VfxEffect, opts?: { holdAtMs?: number }) => void
  /** Change a hold's duration. Historised (spec: hold edits are undoable). */
  updateHoldDuration: (id: string, holdDurationMs: number) => void
  /** Delete a hold AND its attached effects as one undoable operation. */
  removeHold: (id: string) => void
  removeEffect: (id: string) => void
  clearAll: () => void
  selectEffect: (id: string | null) => void
  /** Toggle a player `trackId` in the pinned distance pair. Adding a third
   *  drops the oldest (keep the two most-recent); clicking a pinned player
   *  again removes it. */
  togglePinnedTrack: (trackId: number) => void
  /** Set (or clear) the pending man-mark defender after the first click. */
  setManMarkPendingDefender: (trackId: number | null) => void
  /** Patch a specific effect by id; ignored if id missing or kind mismatches.
   *  NOT historised — slider drags fire dozens of these per second and would
   *  spam the undo stack. Use the start/commit pattern if a future caller
   *  wants undoable property edits. */
  updateEffect: <K extends VfxEffect['kind']>(
    id: string,
    patch: Partial<Extract<VfxEffect, { kind: K }>>
  ) => void
  /** Translate a whole effect by a normalized delta (dragging its selection
   *  box). NOT historised — like endpoint/slider drags, a move is a continuous
   *  gesture that shouldn't spam the undo stack. */
  moveEffectBy: (id: string, dx: number, dy: number) => void
  setPreview: (preview: TwoPointPreview | null) => void
  startZone: () => void
  addZonePoint: (point: Vec2Norm) => void
  setZoneCursor: (cursor: Vec2Norm | null) => void
  /** Commit the in-progress polygon. `pointsField` (pitch metres, one per
   *  vertex) is captured by the caller when the clip is calibrated so the zone
   *  can lock to the grass; omitted for an uncalibrated clip. `holdAtMs`
   *  attaches the zone to the paused frame's hold, like `addEffect`. */
  commitZone: (
    pointsField?: readonly (readonly [number, number])[],
    holdAtMs?: number
  ) => void
  cancelZone: () => void
  /** Begin a linked-rings chain (clears any prior draft). */
  startLinkedRings: () => void
  /** Append a node to the in-progress chain (starts one if none). */
  addLinkedRingNode: (node: LinkedRingNode) => void
  setLinkedRingsCursor: (cursor: Vec2Norm | null) => void
  /** Commit the chain as a `linkedRings` effect (needs ≥2 nodes). `holdAtMs`
   *  attaches it to the paused frame's hold, like `addEffect`. */
  commitLinkedRings: (holdAtMs?: number) => void
  /** Commit the same node chain as a filled `formationArea` (needs ≥3 nodes). */
  commitFormationArea: (holdAtMs?: number) => void
  /** Commit the first three chain points as a static `visionCone`
   *  (apex, left, right). */
  commitVisionCone: (holdAtMs?: number) => void
  cancelLinkedRings: () => void
  setDefaultColor: (color: string) => void
  setDefaultHoldMs: (ms: number) => void
  /** Seed the next spotlight's look — 'ring' (Halo tile) or 'beam' (Spotlight
   *  tile), which share the one `spotlight` tool. */
  setSpotlightVariant: (variant: 'ring' | 'beam') => void
  /** Select which shape the `arrow` tool draws next (straight / dribble). */
  setActiveArrowShape: (shape: 'straight' | 'dribble') => void
  /** Patch one arrow shape's remembered preferences (colour / width / head /
   *  dash) — the shape that was just used or is being configured. */
  setArrowDefault: (
    shape: ArrowShapeKey,
    patch: Partial<ArrowShapeDefaults>
  ) => void
  setFreeFormDefault: (patch: Partial<VfxDefaults['freeForm']>) => void
  setTimerDefault: (patch: Partial<VfxDefaults['timer']>) => void
  setDefaultTextSize: (size: number) => void
  /** Patch the zone remembered look (colour / fill opacity). `fillAlpha` is
   *  clamped to [0,1]. */
  setZoneDefault: (patch: Partial<VfxDefaults['zone']>) => void
  /** Patch the pitch-rectangle remembered look (colour / fill opacity). */
  setCarpetRectDefault: (patch: Partial<VfxDefaults['carpetRect']>) => void
  /** Patch the formation-area remembered look (colour / fill opacity). */
  setFormationDefault: (patch: Partial<VfxDefaults['formationArea']>) => void
  /** Patch the terrain-line remembered look (colour / stroke width). */
  setTerrainLineDefault: (patch: Partial<VfxDefaults['terrainLine']>) => void
  /** Patch the vision-cone remembered look (colour). */
  setVisionConeDefault: (patch: Partial<VfxDefaults['visionCone']>) => void
  /** Pop one snapshot from `past`, apply it, push the current state to
   *  `future`. Selectors `canUndo`/`canRedo` gate the UI buttons. */
  undo: () => void
  redo: () => void
}

const initialState: VfxState = {
  effects: [],
  holds: [],
  activeArrowShape: 'straight',
  selectedTool: 'none',
  selectedEffectId: null,
  pinnedTrackIds: [],
  manMarkPendingDefenderId: null,
  preview: null,
  zoneDraft: null,
  linkedRingsDraft: null,
  past: [],
  future: [],
  defaults: {
    color: '#facc15',
    // Each shape starts amber; the dribble is a touch smaller overall.
    straight: {
      color: '#facc15',
      width: DEFAULT_ARROW_WIDTH,
      head: 'single',
      dashed: false,
      shine: null,
    },
    dribble: {
      color: '#facc15',
      width: 2,
      head: 'single',
      dashed: false,
      shine: null,
    },
    lob: {
      color: '#facc15',
      width: DEFAULT_ARROW_WIDTH,
      head: 'single',
      dashed: false,
      shine: null,
    },
    freeForm: { color: '#facc15', width: DEFAULT_ARROW_WIDTH },
    timer: { color: '#facc15', fontSize: 28 },
    text: { fontSize: 18 },
    zone: { color: '#facc15', fillAlpha: 0.25 },
    magnifier: { radius: 0.12, zoom: 2 },
    arrow3d: { shaftWidthM: 0.6 },
    arc3d: { arcHeightM: 5 },
    carpetRect: { color: '#facc15', fillAlpha: 0.25 },
    formationArea: { color: '#facc15', fillAlpha: 0.25 },
    // Thin + red by default (matches the reference offside/defensive line look).
    terrainLine: { color: '#ef4444', width: 2 },
    visionCone: { color: '#ef4444' },
    spotlight: { variant: 'ring', radiusM: 1.5 },
    linkedRings: { radiusM: 1.5 },
    defaultHoldMs: 5000,
  },
}

/** Push the current (effects, holds, selectedEffectId) onto `past`, drop
 *  forward history (the classic "branch redo" model), cap at MAX_HISTORY. */
function pushHistory(
  state: Pick<VfxState, 'effects' | 'holds' | 'selectedEffectId' | 'past'>
): Pick<VfxState, 'past' | 'future'> {
  const snapshot: HistorySnapshot = {
    effects: state.effects,
    holds: state.holds,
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
          // Cancel an in-progress linked-rings chain when leaving the tool.
          // The point-chain draft backs the linked-rings, formation-area and
          // vision-cone tools; keep it only while one of them is active.
          linkedRingsDraft:
            tool === 'linkedRings' ||
            tool === 'formationArea' ||
            tool === 'visionCone'
              ? s.linkedRingsDraft
              : null,
          // Drop a stale selection when leaving select mode so the highlight
          // doesn't linger after the toolbar context changes.
          selectedEffectId: tool === 'select' ? s.selectedEffectId : null,
          // Cancel an in-progress man-mark pick when leaving the tool.
          manMarkPendingDefenderId:
            tool === 'manMark' ? s.manMarkPendingDefenderId : null,
        })),
      setEffects: effects =>
        // Switching clips wipes history — undo across clips would be very
        // surprising. See JSDoc on setEffects in the actions interface.
        set({
          effects,
          holds: [],
          selectedEffectId: null,
          pinnedTrackIds: [],
          manMarkPendingDefenderId: null,
          past: [],
          future: [],
        }),
      setHolds: holds =>
        set({
          holds: normalizeHolds(holds),
          past: [],
          future: [],
        }),
      addEffect: (effect, opts) =>
        set(s => {
          const holdAtMs = opts?.holdAtMs
          // Finishing an effect drops the drawing tool and switches to Select,
          // with the fresh effect highlighted so it's ready to nudge/edit —
          // analysts draw one thing at a time, then adjust it.
          const afterDraw = {
            selectedTool: 'select' as VfxToolKind,
            selectedEffectId: effect.id,
          }
          if (holdAtMs === undefined) {
            return {
              effects: [...s.effects, effect],
              ...afterDraw,
              ...pushHistory(s),
            }
          }
          const existing = holdAtSourceMs(s.holds, holdAtMs)
          const target: HoldSegment = existing ?? {
            id: crypto.randomUUID(),
            sourceMs: holdAtMs,
            holdDurationMs: s.defaults.defaultHoldMs,
          }
          return {
            effects: [...s.effects, { ...effect, holdId: target.id }],
            holds: existing ? s.holds : normalizeHolds([...s.holds, target]),
            ...afterDraw,
            ...pushHistory(s),
          }
        }),
      updateHoldDuration: (id, holdDurationMs) =>
        set(s => {
          if (!Number.isFinite(holdDurationMs) || holdDurationMs <= 0) return s
          if (!s.holds.some(h => h.id === id)) return s
          return {
            holds: s.holds.map(h =>
              h.id === id ? { ...h, holdDurationMs } : h
            ),
            ...pushHistory(s),
          }
        }),
      removeHold: id =>
        set(s => {
          if (!s.holds.some(h => h.id === id)) return s
          const keptEffects = s.effects.filter(e => e.holdId !== id)
          return {
            holds: s.holds.filter(h => h.id !== id),
            effects: keptEffects,
            selectedEffectId:
              s.selectedEffectId &&
              keptEffects.some(e => e.id === s.selectedEffectId)
                ? s.selectedEffectId
                : null,
            ...pushHistory(s),
          }
        }),
      removeEffect: id =>
        set(s => {
          const effects = s.effects.filter(e => e.id !== id)
          // Drop a freeze-frame hold once its last drawing is gone — the hold's
          // duration/delete UI now lives on the effect toolbar rather than a
          // timeline block, so an orphaned hold would otherwise freeze playback
          // with nothing to show and no way to remove it.
          const holds = s.holds.filter(h =>
            effects.some(e => e.holdId === h.id)
          )
          return {
            effects,
            holds,
            selectedEffectId:
              s.selectedEffectId === id ? null : s.selectedEffectId,
            ...pushHistory(s),
          }
        }),
      clearAll: () =>
        set(s => ({
          effects: [],
          // Emptied holds go too — an effect-less hold would still freeze
          // playback, which reads as a bug after "clear all".
          holds: [],
          preview: null,
          zoneDraft: null,
          linkedRingsDraft: null,
          selectedEffectId: null,
          ...pushHistory(s),
        })),
      selectEffect: id => set({ selectedEffectId: id }),
      togglePinnedTrack: trackId =>
        set(s => {
          if (s.pinnedTrackIds.includes(trackId)) {
            return {
              pinnedTrackIds: s.pinnedTrackIds.filter(t => t !== trackId),
            }
          }
          // Keep the two most-recent (drop the oldest when a third arrives).
          return { pinnedTrackIds: [...s.pinnedTrackIds, trackId].slice(-2) }
        }),
      setManMarkPendingDefender: trackId =>
        set({ manMarkPendingDefenderId: trackId }),
      updateEffect: (id, patch) =>
        set(s => ({
          effects: s.effects.map(e =>
            e.id === id ? ({ ...e, ...patch } as VfxEffect) : e
          ),
        })),
      moveEffectBy: (id, dx, dy) =>
        set(s => ({
          effects: s.effects.map(e =>
            e.id === id ? translateEffect(e, dx, dy) : e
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
      commitZone: (pointsField, holdAtMs) =>
        set(s => {
          if (!s.zoneDraft || s.zoneDraft.points.length < 3) return s
          // Only keep field coords if one was captured per vertex.
          const fieldOk =
            pointsField != null &&
            pointsField.length === s.zoneDraft.points.length
          const existing =
            holdAtMs !== undefined ? holdAtSourceMs(s.holds, holdAtMs) : null
          const target: HoldSegment | null =
            holdAtMs === undefined
              ? null
              : (existing ?? {
                  id: crypto.randomUUID(),
                  sourceMs: holdAtMs,
                  holdDurationMs: s.defaults.defaultHoldMs,
                })
          const zone: ZoneEffect = {
            id: crypto.randomUUID(),
            kind: 'zone',
            points: [...s.zoneDraft.points],
            ...(fieldOk ? { pointsField: [...pointsField] } : {}),
            ...(target ? { holdId: target.id } : {}),
            fill: colorWithAlpha(
              s.defaults.zone.color,
              s.defaults.zone.fillAlpha
            ),
            stroke: colorWithAlpha(s.defaults.zone.color, 0.95),
            strokeWidth: 2,
          }
          return {
            effects: [...s.effects, zone],
            holds:
              target && !existing
                ? normalizeHolds([...s.holds, target])
                : s.holds,
            zoneDraft: null,
            ...pushHistory(s),
          }
        }),
      cancelZone: () => set({ zoneDraft: null }),
      startLinkedRings: () =>
        set({ linkedRingsDraft: { nodes: [], cursor: null } }),
      addLinkedRingNode: node =>
        set(s => ({
          linkedRingsDraft: s.linkedRingsDraft
            ? {
                ...s.linkedRingsDraft,
                nodes: [...s.linkedRingsDraft.nodes, node],
              }
            : { nodes: [node], cursor: node.center },
        })),
      setLinkedRingsCursor: cursor =>
        set(s =>
          s.linkedRingsDraft
            ? { linkedRingsDraft: { ...s.linkedRingsDraft, cursor } }
            : s
        ),
      commitLinkedRings: holdAtMs =>
        set(s => {
          if (!s.linkedRingsDraft || s.linkedRingsDraft.nodes.length < 2) {
            return s
          }
          const existing =
            holdAtMs !== undefined ? holdAtSourceMs(s.holds, holdAtMs) : null
          const target: HoldSegment | null =
            holdAtMs === undefined
              ? null
              : (existing ?? {
                  id: crypto.randomUUID(),
                  sourceMs: holdAtMs,
                  holdDurationMs: s.defaults.defaultHoldMs,
                })
          const effect: LinkedRingsEffect = {
            id: crypto.randomUUID(),
            kind: 'linkedRings',
            nodes: s.linkedRingsDraft.nodes.map(n => ({ ...n })),
            ...(target ? { holdId: target.id } : {}),
            color: s.defaults.color,
            radiusM: s.defaults.linkedRings.radiusM,
          }
          return {
            effects: [...s.effects, effect],
            holds:
              target && !existing
                ? normalizeHolds([...s.holds, target])
                : s.holds,
            linkedRingsDraft: null,
            ...pushHistory(s),
          }
        }),
      commitFormationArea: holdAtMs =>
        set(s => {
          if (!s.linkedRingsDraft || s.linkedRingsDraft.nodes.length < 3) {
            return s
          }
          const existing =
            holdAtMs !== undefined ? holdAtSourceMs(s.holds, holdAtMs) : null
          const target: HoldSegment | null =
            holdAtMs === undefined
              ? null
              : (existing ?? {
                  id: crypto.randomUUID(),
                  sourceMs: holdAtMs,
                  holdDurationMs: s.defaults.defaultHoldMs,
                })
          const effect: FormationAreaEffect = {
            id: crypto.randomUUID(),
            kind: 'formationArea',
            nodes: s.linkedRingsDraft.nodes.map(n => ({ ...n })),
            ...(target ? { holdId: target.id } : {}),
            color: s.defaults.formationArea.color,
            fill: colorWithAlpha(
              s.defaults.formationArea.color,
              s.defaults.formationArea.fillAlpha
            ),
            radiusM: s.defaults.linkedRings.radiusM,
          }
          return {
            effects: [...s.effects, effect],
            holds:
              target && !existing
                ? normalizeHolds([...s.holds, target])
                : s.holds,
            linkedRingsDraft: null,
            ...pushHistory(s),
          }
        }),
      commitVisionCone: holdAtMs =>
        set(s => {
          const nodes = s.linkedRingsDraft?.nodes
          if (!nodes || nodes.length < 3) return s
          const [apex, left, right] = nodes
          if (!apex || !left || !right) return s
          const existing =
            holdAtMs !== undefined ? holdAtSourceMs(s.holds, holdAtMs) : null
          const target: HoldSegment | null =
            holdAtMs === undefined
              ? null
              : (existing ?? {
                  id: crypto.randomUUID(),
                  sourceMs: holdAtMs,
                  holdDurationMs: s.defaults.defaultHoldMs,
                })
          const effect: VisionConeEffect = {
            id: crypto.randomUUID(),
            kind: 'visionCone',
            apex: apex.center,
            left: left.center,
            right: right.center,
            ...(target ? { holdId: target.id } : {}),
            color: s.defaults.visionCone.color,
          }
          return {
            effects: [...s.effects, effect],
            holds:
              target && !existing
                ? normalizeHolds([...s.holds, target])
                : s.holds,
            linkedRingsDraft: null,
            ...pushHistory(s),
          }
        }),
      cancelLinkedRings: () => set({ linkedRingsDraft: null }),
      setDefaultColor: color =>
        set(s => ({ defaults: { ...s.defaults, color } })),
      setDefaultHoldMs: ms =>
        set(s => ({
          defaults: {
            ...s.defaults,
            defaultHoldMs:
              Number.isFinite(ms) && ms > 0 ? ms : s.defaults.defaultHoldMs,
          },
        })),
      setSpotlightVariant: variant =>
        set(s => ({
          defaults: {
            ...s.defaults,
            spotlight: { ...s.defaults.spotlight, variant },
          },
        })),
      setActiveArrowShape: shape => set({ activeArrowShape: shape }),
      setArrowDefault: (shape, patch) =>
        set(s => ({
          defaults: {
            ...s.defaults,
            [shape]: { ...s.defaults[shape], ...patch },
          },
        })),
      setFreeFormDefault: patch =>
        set(s => ({
          defaults: {
            ...s.defaults,
            freeForm: { ...s.defaults.freeForm, ...patch },
          },
        })),
      setTimerDefault: patch =>
        set(s => ({
          defaults: {
            ...s.defaults,
            timer: { ...s.defaults.timer, ...patch },
          },
        })),
      setDefaultTextSize: fontSize =>
        set(s => ({
          defaults: { ...s.defaults, text: { ...s.defaults.text, fontSize } },
        })),
      setZoneDefault: patch =>
        set(s => ({
          defaults: {
            ...s.defaults,
            zone: mergeFill(s.defaults.zone, patch),
          },
        })),
      setCarpetRectDefault: patch =>
        set(s => ({
          defaults: {
            ...s.defaults,
            carpetRect: mergeFill(s.defaults.carpetRect, patch),
          },
        })),
      setFormationDefault: patch =>
        set(s => ({
          defaults: {
            ...s.defaults,
            formationArea: mergeFill(s.defaults.formationArea, patch),
          },
        })),
      setTerrainLineDefault: patch =>
        set(s => ({
          defaults: {
            ...s.defaults,
            terrainLine: { ...s.defaults.terrainLine, ...patch },
          },
        })),
      setVisionConeDefault: patch =>
        set(s => ({
          defaults: {
            ...s.defaults,
            visionCone: { ...s.defaults.visionCone, ...patch },
          },
        })),
      undo: () =>
        set(s => {
          const prev = s.past.at(-1)
          if (!prev) return s
          const currentSnapshot: HistorySnapshot = {
            effects: s.effects,
            holds: s.holds,
            selectedEffectId: s.selectedEffectId,
          }
          return {
            effects: prev.effects,
            holds: prev.holds,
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
            holds: s.holds,
            selectedEffectId: s.selectedEffectId,
          }
          return {
            effects: next.effects,
            holds: next.holds,
            selectedEffectId: next.selectedEffectId,
            past: [...s.past, currentSnapshot],
            future: s.future.slice(0, -1),
          }
        }),
    }),
    { name: 'vfxStore' }
  )
)

/** Construct an ArrowEffect using the active arrow shape's remembered
 *  preferences (straight vs dribble). */
export function makeArrowFromPreview(preview: ArrowPreview): ArrowEffect {
  const { defaults, activeArrowShape } = useVfxStore.getState()
  const d =
    activeArrowShape === 'dribble' ? defaults.dribble : defaults.straight
  return {
    id: crypto.randomUUID(),
    kind: 'arrow',
    start: preview.start,
    end: preview.end,
    color: colorWithAlpha(d.color, 0.95),
    width: d.width,
    head: d.head,
    dashed: d.dashed,
    wavy: activeArrowShape === 'dribble',
    ...(d.shine ? { shine: d.shine } : {}),
  }
}

// Re-export so existing call sites that import `colorWithAlpha` from
// the store keep working.  The implementation lives in `../lib/hexColor`
// alongside the other hex helpers; this keeps a single source of truth
// and gives callers `#rgb` shorthand support for free.
export { colorWithAlpha }
