import { create } from 'zustand'
import { devtools } from 'zustand/middleware'

import { colorWithAlpha } from '@/features/vfx/lib/hexColor'
import { DEFAULT_ARROW_WIDTH } from '@/features/vfx/lib/arrowStyle'
import { isDynamicEffect } from '@/features/vfx/lib/effectClassify'
import {
  defaultEnterFor,
  nextStaggerDelayMs,
} from '@/features/vfx/lib/enterAnimation'
import { translateEffect } from '@/features/vfx/lib/moveEffect'
import {
  clampHoldDurationMs,
  normalizeHolds,
} from '@/features/vfx/lib/presentationTime'
import { DEFAULT_SPOTLIGHT_TRAIL_DURATION_MS } from '@/features/vfx/lib/spotlightTrail'
import { DEFAULT_TRACKED_PLAYER_RING_STYLE } from '@/features/vfx/lib/trackedPlayerRing'
import type {
  ArrowEffect,
  ArrowHead,
  FormationAreaEffect,
  HoldSegment,
  LinkedRingNode,
  LinkedRingsEffect,
  ManMarkEffect,
  ShineSpec,
  TrackedPlayerRingStyle,
  Vec2Norm,
  VfxEffect,
  VfxToolKind,
  VisionConeEffect,
  ZoneEffect,
  ZoneFillStyle,
} from '@/features/vfx/types'

/**
 * In-flight arrow being dragged. Stored separately from `effects` so we can
 * render a live preview without committing a half-finished arrow on every
 * mousemove.
 */
/**
 * Generic 2-point in-flight preview. Used by Arrow and the pitch-aware
 * two-point tools
 * — the canvas reads `kind` to decide which drawer to call for the
 * dashed preview overlay. Kept as one shape so we don't carry three
 * parallel preview slots through the store.
 */
export interface TwoPointPreview {
  kind: 'arrow' | 'arrow3d' | 'arc3d' | 'terrainLine'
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
  /** Player hit under each click, used only for the authoring Halo preview. */
  trackIds: (number | null)[]
  cursor: Vec2Norm | null
}

/** In-progress "linked rings" chain: each click appends a static node (snapped
 *  to a clicked player's feet, but not bound — following is opted into later
 *  via the toolbar's crosshair), Enter commits (≥2 nodes). */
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
  /** Pre-edit state captured for one continuous pointer/property gesture. */
  gestureSnapshot: HistorySnapshot | null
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
  /** Calibrated endpoint-distance label for new arrows of this shape. */
  showDistance: boolean
}

export interface VfxDefaults {
  /** Shared base colour for the tools that don't own a per-kind colour bag —
   *  magnifier / linkedRings — stored as
   *  `#rrggbb`. Arrow tools and the four shape tools each keep their own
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
    /** Text label colour. */
    color: string
    /** Font size in CSS pixels. */
    fontSize: number
  }
  zone: {
    /** Base `#rrggbb` fill colour, rendered at the fixed tactical-area alpha. */
    color: string
    /** Uniform fill or alternating transparent / coloured vertical bands. */
    fillStyle: ZoneFillStyle
    /** Independent opaque perimeter colour. */
    strokeColor: string
    /** Independent forced clockwise-shine colour. */
    shineColor: string
    /** Calibrated labels for every closed perimeter edge. */
    showDistance: boolean
    /** Calibrated integer square-metre label inside the Zone. */
    showArea: boolean
  }
  magnifier: {
    /** Independently remembered border colour. */
    color: string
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
  formationArea: {
    /** Base `#rrggbb` colour — ring/line opaque, fill uses fixed 40% alpha. */
    color: string
    /** Visual treatment for new formation rings. */
    ringStyle: TrackedPlayerRingStyle
    /** Calibrated N−1 connector labels for new formation areas. */
    showDistance: boolean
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
    /** Independently remembered Halo / Spotlight colours. */
    color: Record<'ring' | 'beam', string>
    /** Independently remembered ring style ids. */
    ringStyle: Record<'ring' | 'beam', TrackedPlayerRingStyle>
    /** Per-variant trail defaults: Halo (`ring`) and Spotlight (`beam`). */
    trailEnabled: Record<'ring' | 'beam', boolean>
    /** Remembered source-time history window for new trails. */
    trailDurationMs: number
  }
  linkedRings: {
    /** Ring and connector colour for new chains. */
    color: string
    /** Visual treatment for new chain rings. */
    ringStyle: TrackedPlayerRingStyle
    /** Per-node ring radius in pitch metres. */
    radiusM: number
    /** Calibrated N−1 connector labels for new ring chains. */
    showDistance: boolean
  }
  manMark: {
    /** Visual treatment for both role-coloured rings. */
    ringStyle: TrackedPlayerRingStyle
    /** Calibrated defender-to-attacker label for new man markings. */
    showDistance: boolean
  }
  playerPlate: {
    /** Colours of new plates, by the player's team. */
    homeColor: string
    awayColor: string
    showSpeed: boolean
  }
  /** Duration of an implicitly created freeze-frame hold, in presentation
   *  ms. Applied when drawing while paused spawns a new hold. 3 s is the
   *  confirmed default; `telestration-scenario-ux`'s design doc assumed 5 s
   *  and that assumption was resolved in favour of the shipped behaviour. */
  defaultHoldMs: number
}

const MAX_HISTORY = 50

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
  /** Bind an effect to a player, starting the follow at `atMs`. */
  bindEffectToTrack: (id: string, trackId: number, atMs?: number) => void
  /**
   * Re-pin a node chain (linked rings / formation area) node-by-node: entry `i`
   * is the player `trackId` node `i` should follow, or undefined to leave it
   * static at `centers[i]`. This is the chain's follow/static toggle — with any
   * node pinned the effect goes dynamic, so it leaves its freeze hold and
   * starts at `atMs`, exactly like `bindEffectToTrack`.
   */
  setChainNodeTracks: (
    id: string,
    nodes: readonly { center: Vec2Norm; trackId?: number }[],
    atMs?: number
  ) => void
  /** Re-pin a Zone vertex-by-vertex. Numeric ids follow player feet; null
   * entries remain static. Turning every entry off snapshots the supplied
   * points and removes Zone tracking. */
  setZonePointTracks: (
    id: string,
    points: readonly Vec2Norm[],
    pointTrackIds: readonly (number | null)[],
    atMs?: number
  ) => void
  /**
   * Toggle a two-player Man Marking pair between live tracks and a static
   * snapshot. Static mode joins/creates the hold at `atMs`; dynamic mode leaves
   * the hold and begins following there.
   */
  setManMarkTracking: (
    id: string,
    tracking: boolean,
    snapshot: Pick<ManMarkEffect, 'defenderCenter' | 'attackerCenter'>,
    atMs: number
  ) => void
  /** Change a hold's duration. Historised (spec: hold edits are undoable). */
  updateHoldDuration: (id: string, holdDurationMs: number) => void
  /** Delete a hold AND its attached effects as one undoable operation. */
  removeHold: (id: string) => void
  removeEffect: (id: string) => void
  clearAll: () => void
  selectEffect: (id: string | null) => void
  /** Set (or clear) the pending man-mark defender after the first click. */
  setManMarkPendingDefender: (trackId: number | null) => void
  /** Patch a specific effect by id; ignored if id missing or kind mismatches.
   *  Outside a gesture this is one undoable discrete edit. Inside a gesture,
   *  intermediate patches share the snapshot captured by `beginGesture`. */
  updateEffect: <K extends VfxEffect['kind']>(
    id: string,
    patch: Partial<Extract<VfxEffect, { kind: K }>>
  ) => void
  /** Translate a whole effect by a normalized delta. Pointer callers wrap
   *  repeated moves in begin/commitGesture so the drag is one undo step. */
  moveEffectBy: (id: string, dx: number, dy: number) => void
  setPreview: (preview: TwoPointPreview | null) => void
  startZone: () => void
  addZonePoint: (point: Vec2Norm, trackId?: number) => void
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
  /** Patch remembered Halo / Spotlight appearance defaults. */
  setSpotlightDefault: (patch: Partial<VfxDefaults['spotlight']>) => void
  /** Remember Trail independently for the Halo or Spotlight tile. */
  setSpotlightTrailEnabled: (variant: 'ring' | 'beam', enabled: boolean) => void
  /** Remember Halo and Spotlight colours independently. */
  setSpotlightColor: (variant: 'ring' | 'beam', color: string) => void
  /** Seed a ring style without coupling the two spotlight variants. */
  setSpotlightRingStyle: (
    variant: 'ring' | 'beam',
    style: TrackedPlayerRingStyle
  ) => void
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
  setTextDefault: (patch: Partial<VfxDefaults['text']>) => void
  /** Patch the Magnifier remembered border colour / geometry. */
  setMagnifierDefault: (patch: Partial<VfxDefaults['magnifier']>) => void
  /** Patch the Zone remembered colours and measurement options. */
  setZoneDefault: (patch: Partial<VfxDefaults['zone']>) => void
  /** Patch the Formation Area remembered colour and measurement option. */
  setFormationDefault: (patch: Partial<VfxDefaults['formationArea']>) => void
  /** Patch the linked-rings remembered options. */
  setLinkedRingsDefault: (patch: Partial<VfxDefaults['linkedRings']>) => void
  /** Patch the man-marking remembered options. */
  setManMarkDefault: (patch: Partial<VfxDefaults['manMark']>) => void
  setPlayerPlateDefault: (patch: Partial<VfxDefaults['playerPlate']>) => void
  /** Patch the terrain-line remembered look (colour / stroke width). */
  setTerrainLineDefault: (patch: Partial<VfxDefaults['terrainLine']>) => void
  /** Patch the vision-cone remembered look (colour). */
  setVisionConeDefault: (patch: Partial<VfxDefaults['visionCone']>) => void
  beginGesture: () => void
  commitGesture: () => void
  cancelGesture: () => void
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
  manMarkPendingDefenderId: null,
  preview: null,
  zoneDraft: null,
  linkedRingsDraft: null,
  past: [],
  future: [],
  gestureSnapshot: null,
  defaults: {
    color: '#facc15',
    // Each shape starts amber; the dribble is a touch smaller overall.
    straight: {
      color: '#facc15',
      width: DEFAULT_ARROW_WIDTH,
      head: 'single',
      dashed: false,
      shine: null,
      showDistance: false,
    },
    dribble: {
      color: '#facc15',
      width: 2,
      head: 'single',
      dashed: false,
      shine: null,
      showDistance: false,
    },
    lob: {
      color: '#facc15',
      width: DEFAULT_ARROW_WIDTH,
      head: 'single',
      dashed: false,
      shine: null,
      showDistance: false,
    },
    freeForm: { color: '#facc15', width: DEFAULT_ARROW_WIDTH },
    timer: { color: '#facc15', fontSize: 24 },
    text: { color: '#facc15', fontSize: 24 },
    zone: {
      color: '#facc15',
      fillStyle: 'solid',
      strokeColor: '#ef4444',
      shineColor: '#ffffff',
      showDistance: false,
      showArea: false,
    },
    magnifier: { color: '#facc15', radius: 0.12, zoom: 2 },
    arrow3d: { shaftWidthM: 0.6 },
    arc3d: { arcHeightM: 5 },
    formationArea: {
      color: '#ef4444',
      ringStyle: DEFAULT_TRACKED_PLAYER_RING_STYLE,
      showDistance: false,
    },
    // Thin + red by default (matches the reference offside/defensive line look).
    terrainLine: { color: '#ef4444', width: 2 },
    visionCone: { color: '#ef4444' },
    spotlight: {
      variant: 'ring',
      radiusM: 1.5,
      color: { ring: '#ef4444', beam: '#ef4444' },
      ringStyle: {
        ring: DEFAULT_TRACKED_PLAYER_RING_STYLE,
        beam: DEFAULT_TRACKED_PLAYER_RING_STYLE,
      },
      trailEnabled: { ring: false, beam: false },
      trailDurationMs: DEFAULT_SPOTLIGHT_TRAIL_DURATION_MS,
    },
    linkedRings: {
      color: '#ef4444',
      ringStyle: DEFAULT_TRACKED_PLAYER_RING_STYLE,
      radiusM: 1.5,
      showDistance: false,
    },
    manMark: {
      ringStyle: DEFAULT_TRACKED_PLAYER_RING_STYLE,
      showDistance: false,
    },
    playerPlate: {
      homeColor: '#ef4444',
      awayColor: '#3b82f6',
      showSpeed: true,
    },
    defaultHoldMs: 3000,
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

function appendHistorySnapshot(
  past: readonly HistorySnapshot[],
  snapshot: HistorySnapshot
): HistorySnapshot[] {
  const next = [...past, snapshot]
  if (next.length > MAX_HISTORY) next.shift()
  return next
}

/** Continuous edits defer their one history write until commit. */
function historyForMutation(
  state: Pick<
    VfxState,
    'effects' | 'holds' | 'selectedEffectId' | 'past' | 'gestureSnapshot'
  >
): Partial<Pick<VfxState, 'past' | 'future'>> {
  return state.gestureSnapshot ? {} : pushHistory(state)
}

/**
 * The hold a drawing committed on the frame at `holdAtMs` joins — that frame's
 * existing hold, or a new one.
 *
 * Exact, not within a tolerance. Callers pass the displayed frame's PTS, or
 * the `sourceMs` of the hold that frame already has
 * (`holdSourceMsForDisplayedFrame`), so equality is frame identity. The store
 * used to look the hold up again with a 24 ms tolerance — more than a frame
 * at 50 or 60 fps — so a drawing on the frame after a hold joined that hold,
 * and vanished the moment it was committed.
 */
function holdForFrame(
  state: Pick<VfxState, 'holds' | 'defaults'>,
  holdAtMs: number
): { target: HoldSegment; created: boolean } {
  const existing = state.holds.find(h => h.sourceMs === holdAtMs)
  if (existing) return { target: existing, created: false }
  return {
    target: {
      id: crypto.randomUUID(),
      sourceMs: holdAtMs,
      holdDurationMs: state.defaults.defaultHoldMs,
    },
    created: true,
  }
}

/**
 * Put `effect` on `hold`. Drawings land on a freeze in the order they were
 * drawn, so each one takes the next stagger slot: three arrows on one frozen
 * frame enter one after another without the analyst touching a control. That
 * sequence is the entire point of the freeze workflow — everything popping at
 * once cannot carry a step-by-step explanation.
 *
 * The one attach point for every commit path. Only `addEffect` used to assign
 * the stagger; a Zone, a chain or a vision cone committed on a freeze had no
 * `enter` and appeared whole at the hold's first frame.
 */
function attachToHold<E extends VfxEffect>(
  state: Pick<VfxState, 'effects'>,
  effect: E,
  hold: HoldSegment
): E {
  return {
    ...effect,
    holdId: hold.id,
    enter:
      effect.enter ??
      defaultEnterFor(effect.kind, nextStaggerDelayMs(state.effects, hold.id)),
  }
}

/** `holds` with `target` added when it is new — the same array otherwise, so
 *  the holds persistence sees no change. */
function holdsAfterAttach<H extends readonly HoldSegment[]>(
  holds: H,
  target: HoldSegment | null,
  created: boolean
): H | HoldSegment[] {
  return target && created ? normalizeHolds([...holds, target]) : holds
}

/**
 * Where a freshly-committed node chain (linked rings / formation area / vision
 * cone) lands in time. A chain with any player-bound node is dynamic, so — like
 * a track-bound effect in `addEffect` — it skips the freeze hold and starts on
 * the frame it was drawn on instead of following from the top of the clip.
 */
function chainPlacement(
  state: Pick<VfxState, 'holds' | 'defaults'>,
  nodes: readonly LinkedRingNode[],
  holdAtMs: number | undefined
): {
  target: HoldSegment | null
  created: boolean
  startMs?: number
} {
  if (nodes.some(n => n.trackId !== undefined)) {
    return { target: null, created: false, startMs: holdAtMs }
  }
  if (holdAtMs === undefined) return { target: null, created: false }
  return holdForFrame(state, holdAtMs)
}

/**
 * Holds that still have at least one drawing attached. A freeze hold exists to
 * show its drawings, so once the last one leaves — deleted, or promoted onto
 * the real timeline by binding it to a player — the hold would otherwise stall
 * playback on a frame with nothing on it, with no UI left to remove it (the
 * duration control lives on the effect's toolbar).
 */
function pruneOrphanHolds(
  effects: readonly VfxEffect[],
  holds: readonly HoldSegment[]
): HoldSegment[] {
  return holds.filter(h => effects.some(e => e.holdId === h.id))
}

/** Post-commit state for a click-out chain: drop the drawing tool and select
 *  the new effect so its action bar (confirm / follow / delete) appears —
 *  the same hand-off `addEffect` gives a drag-drawn effect. */
function afterChainCommit(
  id: string
): Pick<VfxState, 'selectedTool' | 'selectedEffectId'> {
  return { selectedTool: 'select', selectedEffectId: id }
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
          manMarkPendingDefenderId: null,
          past: [],
          future: [],
          gestureSnapshot: null,
          // An unfinished shape belongs to the clip it was started on: a Zone
          // begun on clip A and finished on clip B took A's vertices with it.
          preview: null,
          zoneDraft: null,
          linkedRingsDraft: null,
        }),
      setHolds: holds =>
        set({
          holds: normalizeHolds(holds),
          past: [],
          future: [],
        }),
      addEffect: (effect, opts) =>
        set(s => {
          // A track-bound (following) effect must live on the real timeline so
          // it can follow its player during playback. Never scope it to a
          // freeze hold, where the frame — and the player — don't move (that
          // made a bound spotlight vanish after the hold and never follow).
          const dynamic = isDynamicEffect(effect)
          const holdAtMs = dynamic ? undefined : opts?.holdAtMs
          // A follow starts where the analyst created it: without a startMs the
          // effect would be visible — and tracking — from the top of the clip,
          // as if it had followed the player all along.
          const placed =
            dynamic && effect.startMs == null && opts?.holdAtMs != null
              ? { ...effect, startMs: opts.holdAtMs }
              : effect
          // Finishing an effect drops the drawing tool and switches to Select,
          // with the fresh effect highlighted so it's ready to nudge/edit —
          // analysts draw one thing at a time, then adjust it.
          const afterDraw = {
            selectedTool: 'select' as VfxToolKind,
            selectedEffectId: effect.id,
          }
          if (holdAtMs === undefined) {
            return {
              effects: [...s.effects, placed],
              ...afterDraw,
              ...pushHistory(s),
            }
          }
          const { target, created } = holdForFrame(s, holdAtMs)
          return {
            effects: [...s.effects, attachToHold(s, effect, target)],
            holds: holdsAfterAttach(s.holds, target, created),
            ...afterDraw,
            ...pushHistory(s),
          }
        }),
      updateHoldDuration: (id, requestedMs) =>
        set(s => {
          const holdDurationMs = clampHoldDurationMs(requestedMs)
          if (holdDurationMs === null) return s
          const current = s.holds.find(h => h.id === id)
          if (!current || current.holdDurationMs === holdDurationMs) return s
          return {
            holds: s.holds.map(h =>
              h.id === id ? { ...h, holdDurationMs } : h
            ),
            ...historyForMutation(s),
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
          const holds = pruneOrphanHolds(effects, s.holds)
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
      setManMarkPendingDefender: trackId =>
        set({ manMarkPendingDefenderId: trackId }),
      updateEffect: (id, patch) =>
        set(s => {
          const effects = s.effects.map(e => {
            if (e.id !== id) return e
            const next = { ...e, ...patch } as VfxEffect
            // Binding a player promotes the effect to the real timeline so it
            // can follow during playback: detach it from any freeze hold, or it
            // would only show for the hold's duration and never track motion.
            if (patch.trackId !== undefined) next.holdId = undefined
            return next
          })
          if (effects.every((effect, index) => effect === s.effects[index])) {
            return s
          }
          return {
            effects,
            holds: pruneOrphanHolds(effects, s.holds),
            ...historyForMutation(s),
          }
        }),
      bindEffectToTrack: (id, trackId, atMs) =>
        set(s => {
          const effects = s.effects.map(e => {
            if (e.id !== id) return e
            // Binding promotes the effect to the real timeline (see
            // `updateEffect`) AND pins the follow's first frame: a follow only
            // tracks forward from where the analyst bound it, so an effect that
            // had no start bound gets one now instead of retroactively
            // following the player from the top of the clip.
            const next = { ...e, trackId, holdId: undefined } as VfxEffect
            if (next.startMs == null && atMs != null) next.startMs = atMs
            return next
          })
          return {
            effects,
            holds: pruneOrphanHolds(effects, s.holds),
            ...historyForMutation(s),
          }
        }),
      setManMarkTracking: (id, tracking, snapshot, atMs) =>
        set(s => {
          const current = s.effects.find(
            (effect): effect is ManMarkEffect =>
              effect.id === id && effect.kind === 'manMark'
          )
          if (!current) return s

          if (tracking) {
            const effects = s.effects.map(effect =>
              effect.id === id
                ? ({
                    ...current,
                    tracking: true,
                    holdId: undefined,
                    startMs: atMs,
                    endMs: undefined,
                  } satisfies ManMarkEffect)
                : effect
            )
            return {
              effects,
              holds: pruneOrphanHolds(effects, s.holds),
              ...historyForMutation(s),
            }
          }

          if (!snapshot.defenderCenter || !snapshot.attackerCenter) return s
          const { target, created } = holdForFrame(s, atMs)
          const others = s.effects.filter(effect => effect.id !== id)
          const snapshotEffect = attachToHold(
            { effects: others },
            {
              ...current,
              tracking: false,
              defenderCenter: snapshot.defenderCenter,
              attackerCenter: snapshot.attackerCenter,
              startMs: undefined,
              endMs: undefined,
            } satisfies ManMarkEffect,
            target
          )
          const effects = s.effects.map(effect =>
            effect.id === id ? snapshotEffect : effect
          )
          const pruned = pruneOrphanHolds(effects, s.holds)
          return {
            effects,
            holds: holdsAfterAttach(pruned, target, created),
            ...historyForMutation(s),
          }
        }),
      setChainNodeTracks: (id, nodes, atMs) =>
        set(s => {
          const effects = s.effects.map(e => {
            if (e.id !== id) return e
            if (e.kind !== 'linkedRings' && e.kind !== 'formationArea') return e
            const next = {
              ...e,
              nodes: nodes.map(n =>
                n.trackId === undefined
                  ? { center: n.center }
                  : { center: n.center, trackId: n.trackId }
              ),
            }
            if (!next.nodes.some(n => n.trackId !== undefined)) return next
            // Same promotion as `bindEffectToTrack`: a chain that follows
            // players must live on the real timeline, from this frame on.
            next.holdId = undefined
            if (next.startMs == null && atMs != null) next.startMs = atMs
            return next
          })
          return {
            effects,
            holds: pruneOrphanHolds(effects, s.holds),
            ...historyForMutation(s),
          }
        }),
      setZonePointTracks: (id, points, pointTrackIds, atMs) =>
        set(s => {
          const effects = s.effects.map(effect => {
            if (effect.id !== id || effect.kind !== 'zone') return effect
            const aligned =
              points.length === effect.points.length &&
              pointTrackIds.length === effect.points.length
            if (!aligned) return effect
            const hasBinding = pointTrackIds.some(trackId => trackId !== null)
            const next: ZoneEffect = {
              ...effect,
              points: [...points],
              pointTrackIds: hasBinding ? [...pointTrackIds] : undefined,
              // Zones bind per vertex and never use the base single anchor.
              trackId: undefined,
              pointsField: undefined,
            }
            if (hasBinding) {
              next.holdId = undefined
              if (next.startMs == null && atMs != null) next.startMs = atMs
            }
            return next
          })
          return {
            effects,
            holds: pruneOrphanHolds(effects, s.holds),
            ...historyForMutation(s),
          }
        }),
      moveEffectBy: (id, dx, dy) =>
        set(s => {
          if (dx === 0 && dy === 0) return s
          const effects = s.effects.map(e =>
            e.id === id ? translateEffect(e, dx, dy) : e
          )
          if (effects.every((effect, index) => effect === s.effects[index])) {
            return s
          }
          return { effects, ...historyForMutation(s) }
        }),
      setPreview: preview => set({ preview }),
      startZone: () =>
        set({ zoneDraft: { points: [], trackIds: [], cursor: null } }),
      addZonePoint: (point, trackId) =>
        set(s => ({
          zoneDraft: s.zoneDraft
            ? {
                ...s.zoneDraft,
                points: [...s.zoneDraft.points, point],
                trackIds: [...s.zoneDraft.trackIds, trackId ?? null],
              }
            : {
                points: [point],
                trackIds: [trackId ?? null],
                cursor: point,
              },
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
          const placement =
            holdAtMs !== undefined ? holdForFrame(s, holdAtMs) : null
          const drawn: ZoneEffect = {
            id: crypto.randomUUID(),
            kind: 'zone',
            points: [...s.zoneDraft.points],
            ...(fieldOk ? { pointsField: [...pointsField] } : {}),
            color: s.defaults.zone.color,
            fillStyle: s.defaults.zone.fillStyle,
            stroke: colorWithAlpha(s.defaults.zone.strokeColor, 0.95),
            strokeWidth: 2,
            shineColor: s.defaults.zone.shineColor,
            ...(s.defaults.zone.showDistance ? { showDistance: true } : {}),
            ...(s.defaults.zone.showArea ? { showArea: true } : {}),
          }
          const zone = placement
            ? attachToHold(s, drawn, placement.target)
            : drawn
          return {
            effects: [...s.effects, zone],
            holds: placement
              ? holdsAfterAttach(s.holds, placement.target, placement.created)
              : s.holds,
            zoneDraft: null,
            ...afterChainCommit(zone.id),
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
          const nodes = s.linkedRingsDraft.nodes.map(n => ({ ...n }))
          const { target, created, startMs } = chainPlacement(
            s,
            nodes,
            holdAtMs
          )
          const drawn: LinkedRingsEffect = {
            id: crypto.randomUUID(),
            kind: 'linkedRings',
            nodes,
            ...(startMs !== undefined ? { startMs } : {}),
            color: s.defaults.linkedRings.color,
            radiusM: s.defaults.linkedRings.radiusM,
            ringStyle: s.defaults.linkedRings.ringStyle,
            ...(s.defaults.linkedRings.showDistance
              ? { showDistance: true }
              : {}),
          }
          const effect = target ? attachToHold(s, drawn, target) : drawn
          return {
            effects: [...s.effects, effect],
            holds: holdsAfterAttach(s.holds, target, created),
            linkedRingsDraft: null,
            ...afterChainCommit(effect.id),
            ...pushHistory(s),
          }
        }),
      commitFormationArea: holdAtMs =>
        set(s => {
          if (!s.linkedRingsDraft || s.linkedRingsDraft.nodes.length < 3) {
            return s
          }
          const nodes = s.linkedRingsDraft.nodes.map(n => ({ ...n }))
          const { target, created, startMs } = chainPlacement(
            s,
            nodes,
            holdAtMs
          )
          const drawn: FormationAreaEffect = {
            id: crypto.randomUUID(),
            kind: 'formationArea',
            nodes,
            ...(startMs !== undefined ? { startMs } : {}),
            color: s.defaults.formationArea.color,
            radiusM: s.defaults.linkedRings.radiusM,
            ringStyle: s.defaults.formationArea.ringStyle,
            ...(s.defaults.formationArea.showDistance
              ? { showDistance: true }
              : {}),
          }
          const effect = target ? attachToHold(s, drawn, target) : drawn
          return {
            effects: [...s.effects, effect],
            holds: holdsAfterAttach(s.holds, target, created),
            linkedRingsDraft: null,
            ...afterChainCommit(effect.id),
            ...pushHistory(s),
          }
        }),
      commitVisionCone: holdAtMs =>
        set(s => {
          const nodes = s.linkedRingsDraft?.nodes
          if (!nodes || nodes.length < 3) return s
          const [apex, left, right] = nodes
          if (!apex || !left || !right) return s
          const placement =
            holdAtMs !== undefined ? holdForFrame(s, holdAtMs) : null
          const drawn: VisionConeEffect = {
            id: crypto.randomUUID(),
            kind: 'visionCone',
            apex: apex.center,
            left: left.center,
            right: right.center,
            color: s.defaults.visionCone.color,
          }
          const effect = placement
            ? attachToHold(s, drawn, placement.target)
            : drawn
          return {
            effects: [...s.effects, effect],
            holds: placement
              ? holdsAfterAttach(s.holds, placement.target, placement.created)
              : s.holds,
            linkedRingsDraft: null,
            ...afterChainCommit(effect.id),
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
            defaultHoldMs: clampHoldDurationMs(ms) ?? s.defaults.defaultHoldMs,
          },
        })),
      setSpotlightVariant: variant =>
        set(s => ({
          defaults: {
            ...s.defaults,
            spotlight: { ...s.defaults.spotlight, variant },
          },
        })),
      setSpotlightDefault: patch =>
        set(s => ({
          defaults: {
            ...s.defaults,
            spotlight: { ...s.defaults.spotlight, ...patch },
          },
        })),
      setSpotlightTrailEnabled: (variant, enabled) =>
        set(s => ({
          defaults: {
            ...s.defaults,
            spotlight: {
              ...s.defaults.spotlight,
              trailEnabled: {
                ...s.defaults.spotlight.trailEnabled,
                [variant]: enabled,
              },
            },
          },
        })),
      setSpotlightColor: (variant, color) =>
        set(s => ({
          defaults: {
            ...s.defaults,
            spotlight: {
              ...s.defaults.spotlight,
              color: { ...s.defaults.spotlight.color, [variant]: color },
            },
          },
        })),
      setSpotlightRingStyle: (variant, style) =>
        set(s => ({
          defaults: {
            ...s.defaults,
            spotlight: {
              ...s.defaults.spotlight,
              ringStyle: {
                ...s.defaults.spotlight.ringStyle,
                [variant]: style,
              },
            },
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
      setTextDefault: patch =>
        set(s => ({
          defaults: {
            ...s.defaults,
            text: { ...s.defaults.text, ...patch },
          },
        })),
      setMagnifierDefault: patch =>
        set(s => ({
          defaults: {
            ...s.defaults,
            magnifier: { ...s.defaults.magnifier, ...patch },
          },
        })),
      setZoneDefault: patch =>
        set(s => ({
          defaults: {
            ...s.defaults,
            zone: { ...s.defaults.zone, ...patch },
          },
        })),
      setFormationDefault: patch =>
        set(s => ({
          defaults: {
            ...s.defaults,
            formationArea: { ...s.defaults.formationArea, ...patch },
          },
        })),
      setLinkedRingsDefault: patch =>
        set(s => ({
          defaults: {
            ...s.defaults,
            linkedRings: { ...s.defaults.linkedRings, ...patch },
          },
        })),
      setManMarkDefault: patch =>
        set(s => ({
          defaults: {
            ...s.defaults,
            manMark: { ...s.defaults.manMark, ...patch },
          },
        })),
      setPlayerPlateDefault: patch =>
        set(s => ({
          defaults: {
            ...s.defaults,
            playerPlate: { ...s.defaults.playerPlate, ...patch },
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
      beginGesture: () =>
        set(s => {
          if (s.gestureSnapshot) return s
          return {
            gestureSnapshot: {
              effects: s.effects,
              holds: s.holds,
              selectedEffectId: s.selectedEffectId,
            },
          }
        }),
      commitGesture: () =>
        set(s => {
          const snapshot = s.gestureSnapshot
          if (!snapshot) return s
          const changed =
            snapshot.effects !== s.effects ||
            snapshot.holds !== s.holds ||
            snapshot.selectedEffectId !== s.selectedEffectId
          return {
            gestureSnapshot: null,
            ...(changed
              ? {
                  past: appendHistorySnapshot(s.past, snapshot),
                  future: [],
                }
              : {}),
          }
        }),
      cancelGesture: () =>
        set(s => {
          const snapshot = s.gestureSnapshot
          if (!snapshot) return s
          return {
            effects: snapshot.effects,
            holds: snapshot.holds,
            selectedEffectId: snapshot.selectedEffectId,
            gestureSnapshot: null,
          }
        }),
      undo: () =>
        set(s => {
          if (s.gestureSnapshot) {
            return {
              effects: s.gestureSnapshot.effects,
              holds: s.gestureSnapshot.holds,
              selectedEffectId: s.gestureSnapshot.selectedEffectId,
              gestureSnapshot: null,
            }
          }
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
          if (s.gestureSnapshot) return s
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
    ...(d.showDistance ? { showDistance: true } : {}),
  }
}

// Re-export so existing call sites that import `colorWithAlpha` from
// the store keep working.  The implementation lives in `../lib/hexColor`
// alongside the other hex helpers; this keeps a single source of truth
// and gives callers `#rgb` shorthand support for free.
export { colorWithAlpha }
