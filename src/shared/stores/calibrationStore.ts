import { create } from 'zustand'

import type { FieldCalibration } from '@/lib/bindings'

/**
 * Surfaces the field-calibration state that previously lived hidden inside
 * `useAutoTrackingPipeline` as a useRef. The auto-pipeline still owns the
 * "invisible" success path (open clip → auto-calibrate → save → AI track);
 * this store just mirrors what it computed so the RightPanel's Calibration
 * section can show progress, surface failures, and let the user trigger
 * a manual override.
 *
 * Status lifecycle for a clip:
 *
 *   idle ──load existing? yes──> auto    (cached calibration found)
 *        └──┐                   └──┐
 *           v                      v
 *      auto-running ──ok──> auto       (CV autocalibrate succeeded ≥ threshold)
 *                      └fail/low──> awaiting-manual   (user must finish)
 *                                       │
 *                                       └─save──> manual
 *
 *  At any point a re-run (Auto map button) flips back to auto-running.
 */
/** One placed correspondence in the inline editor's working set. */
export interface CalibrationWorkingPoint {
  /** Source-video pixel position (the draggable handle). */
  pixel: [number, number]
  /** Field-meter position (FIFA 105×68 frame) this pixel maps to. */
  field: [number, number]
  /**
   * True once the user has placed or dragged this point by hand. Manual points
   * are weighted heavily in the homography solve so a correction actually
   * "sticks" instead of being averaged away by the ~20 auto-seeded points —
   * the fix for "I drag a point but the overlay barely moves and the handle
   * detaches from the line".
   */
  manual?: boolean
}

export type CalibrationStatus =
  | 'idle' // no clip selected
  | 'auto-running' // CV auto-calibrate is in flight
  | 'auto' // resolved by CV autocalibrate
  | 'manual' // resolved by user clicking points
  | 'awaiting-manual' // auto failed / confidence too low → user input required
  | 'failed' // pipeline error

export interface CalibrationState {
  /** The clip this state belongs to. Cleared on clip switch. */
  videoId: string | null
  status: CalibrationStatus
  /** Last auto-calibrate confidence (0..1). Only meaningful when method='cv'/'tvcalib'. */
  confidence: number
  /** `'cv' | 'tvcalib' | 'manual' | ''` — which strategy produced the current calibration. */
  method: string
  /** Resolved calibration record, or null if not yet calibrated. */
  calibration: FieldCalibration | null
  /**
   * Current playhead time (ms), throttle-mirrored from the video element so
   * store-only consumers (RightPanel's Auto map) can anchor a calibration
   * *keyframe* at the frame the user is looking at — the basis for moving-camera
   * time-interpolation (multiple keyframes per clip).
   */
  currentTimeMs: number
  /** Last error message from the pipeline (auto-calibrate or save failure). */
  error: string | null
  /**
   * Flipped to true by RightPanel's "Manual mapping" button. TelestrationPanel
   * watches this and opens `NPointCalibrationDialog` when it goes true. Reset to
   * false on dialog close. Lets the panel control the dialog without
   * threading another callback prop through every component.
   */
  manualOpenRequested: boolean

  // ── Inline calibration editor (P2) ──────────────────────────────────────
  /**
   * True when the main video canvas is in calibration-edit mode: the field
   * overlay is on AND the video is paused. In this mode the canvas draws the
   * reference points as draggable handles and routes pointer events to the
   * calibration drag/place handlers instead of the VFX tools.
   */
  editing: boolean
  /**
   * The schematic reference point (FIELD_REFERENCES id) the user armed in the
   * RightPanel pitch picker. The next click on an empty area of the video
   * places this reference's pixel correspondence. Null = nothing armed.
   */
  armedRefId: string | null
  /**
   * Working set of placed correspondences for the keyframe at the current
   * playhead: `id → { pixel (source px), field (meters) }`. The `id` is the
   * schematic reference id when the point maps to a known landmark (so the
   * picker can show it as "placed"), or a synthetic `auto-*` id for CV
   * correspondences that don't land on a named reference. Seeded from the
   * loaded calibration when editing begins; mutated by drag/place; saved as a
   * keyframe on commit. A plain object (not a Map) so Zustand selector identity
   * changes cleanly trigger the canvas redraw.
   */
  workingPoints: Record<string, CalibrationWorkingPoint>
  /**
   * RightPanel calibration section expanded (wider aside + larger schematic).
   * Persisted only in-memory; resets with the store.
   */
  expanded: boolean
  /**
   * Bumped whenever the clip's stored calibration changes — a field-tracking
   * pass finishes, or a keyframe is saved (inline editor, manual dialog) or
   * deleted. Everything that caches stored calibration refetches on it: the
   * overlay's track series + throttled `calibrationAtTime` cache
   * (TelestrationPanel) and the keyframe list (RightPanel). A save does not
   * necessarily change `status` (every save after the first is still
   * `manual`), so watching status alone misses them.
   */
  calibrationEpoch: number
  /**
   * True when the user started manual marking from scratch (picked a point in
   * the schematic while only auto-seeded points were present): the auto working
   * set is cleared and the video overlay hides the auto mapping until ≥ 4
   * manual points define a new homography. Dragging an existing handle instead
   * refines on top of the auto fit and leaves this false.
   */
  manualFromScratch: boolean
}

export interface CalibrationActions {
  /** Clip changed — reset everything except the new videoId. */
  beginClip: (videoId: string | null) => void
  setStatus: (status: CalibrationStatus) => void
  /**
   * A calibration is now resolved. Omitting `confidence` keeps whatever the
   * pill is already showing — it used to default to 0, so a manual commit
   * (which has no confidence of its own to report) blanked the number until
   * the asynchronous recompute put it back.
   */
  setResolved: (
    calibration: FieldCalibration,
    source: 'auto' | 'manual',
    method?: string,
    confidence?: number
  ) => void
  setAwaitingManual: (method?: string, confidence?: number) => void
  /** Update only the confidence shown in the pill (e.g. recomputed overall
   *  confidence after Auto map / a manual correction) without touching the
   *  resolved calibration or status. */
  setConfidence: (confidence: number) => void
  /** Throttle-mirror the video playhead so store-only consumers can read it. */
  setCurrentTimeMs: (ms: number) => void
  setError: (message: string) => void
  /** RightPanel's Manual map button → ask TelestrationPanel to open the dialog. */
  requestManualOpen: () => void
  /** TelestrationPanel calls this on dialog close so subsequent re-opens work. */
  clearManualOpenRequest: () => void

  // ── Inline calibration editor (P2) ──────────────────────────────────────
  setEditing: (editing: boolean) => void
  /** Arm a schematic reference point (toggles off if already armed). */
  armRef: (refId: string | null) => void
  /** Begin manual marking from scratch: clear the (auto-seeded) working set,
   *  arm `refId` for the first placement, and hide the auto overlay. */
  startManualMarking: (refId: string) => void
  /** Erase all working points and enter fresh-manual mode (hide auto overlay). */
  clearWorkingPoints: () => void
  /** Replace the entire working correspondence set (e.g. seed on edit-begin). */
  setWorkingPoints: (points: Record<string, CalibrationWorkingPoint>) => void
  /** Place a reference point (schematic pick → video click): records both the
   *  clicked pixel and the reference's field-meter position. */
  placeWorkingPoint: (
    id: string,
    pixel: [number, number],
    field: [number, number]
  ) => void
  /** Move an existing point's pixel position (drag), keeping its field coord. */
  moveWorkingPoint: (id: string, pixel: [number, number]) => void
  /** Remove one placed correspondence. */
  removeWorkingPoint: (id: string) => void
  toggleExpanded: () => void
  /** Signal that stored calibration changed (every cache should refetch). */
  bumpCalibrationEpoch: () => void
}

const initialState: CalibrationState = {
  videoId: null,
  status: 'idle',
  confidence: 0,
  method: '',
  calibration: null,
  currentTimeMs: 0,
  error: null,
  manualOpenRequested: false,
  editing: false,
  armedRefId: null,
  workingPoints: {},
  expanded: false,
  calibrationEpoch: 0,
  manualFromScratch: false,
}

export const useCalibrationStore = create<
  CalibrationState & CalibrationActions
>()(set => ({
  ...initialState,
  beginClip: videoId => set({ ...initialState, videoId }),
  setStatus: status => set({ status, error: null }),
  setResolved: (calibration, source, method = '', confidence) =>
    set(state => ({
      status: source === 'auto' ? 'auto' : 'manual',
      calibration,
      method: source === 'manual' ? 'manual' : method,
      confidence: confidence ?? state.confidence,
      error: null,
      // A resolved calibration is now the basis again (e.g. after a manual
      // commit), so the overlay should fall back to it rather than stay hidden.
      manualFromScratch: false,
    })),
  setAwaitingManual: (method = '', confidence = 0) =>
    set({
      status: 'awaiting-manual',
      method,
      confidence,
      error: null,
    }),
  setConfidence: confidence => set({ confidence }),
  setCurrentTimeMs: ms => set({ currentTimeMs: ms }),
  setError: message => set({ status: 'failed', error: message }),
  requestManualOpen: () => set({ manualOpenRequested: true }),
  clearManualOpenRequest: () => set({ manualOpenRequested: false }),
  setEditing: editing =>
    set(state =>
      // Leaving edit mode disarms any primed reference + ends any fresh-manual
      // session so re-entering starts clean.
      editing === state.editing
        ? state
        : {
            editing,
            armedRefId: editing ? state.armedRefId : null,
            manualFromScratch: editing ? state.manualFromScratch : false,
          }
    ),
  armRef: refId =>
    set(state => ({
      armedRefId: state.armedRefId === refId ? null : refId,
    })),
  startManualMarking: refId =>
    set({ workingPoints: {}, armedRefId: refId, manualFromScratch: true }),
  clearWorkingPoints: () =>
    set({ workingPoints: {}, armedRefId: null, manualFromScratch: true }),
  setWorkingPoints: points => set({ workingPoints: points }),
  placeWorkingPoint: (id, pixel, field) =>
    set(state => ({
      workingPoints: {
        ...state.workingPoints,
        [id]: { pixel, field, manual: true },
      },
      // Placing the armed reference consumes it.
      armedRefId: state.armedRefId === id ? null : state.armedRefId,
    })),
  moveWorkingPoint: (id, pixel) =>
    set(state => {
      const existing = state.workingPoints[id]
      if (!existing) return state
      return {
        workingPoints: {
          ...state.workingPoints,
          [id]: { ...existing, pixel, manual: true },
        },
      }
    }),
  removeWorkingPoint: id =>
    set(state => {
      if (!(id in state.workingPoints)) return state
      const { [id]: _removed, ...next } = state.workingPoints
      return { workingPoints: next }
    }),
  toggleExpanded: () => set(state => ({ expanded: !state.expanded })),
  bumpCalibrationEpoch: () =>
    set(state => ({ calibrationEpoch: state.calibrationEpoch + 1 })),
}))
