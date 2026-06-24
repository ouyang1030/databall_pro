import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Loader2,
  GripVerticalIcon,
  Minus,
  MousePointer2,
  Move3d,
  PenTool,
  Redo2,
  Ruler,
  Search,
  Share,
  Trash2,
  Undo2,
} from 'lucide-react'
import { convertFileSrc } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'
import { listen } from '@tauri-apps/api/event'
import { toast } from 'sonner'

import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from '@/components/ui/resizable'
import { cn } from '@/lib/utils'
import { logger } from '@/lib/logger'
import {
  VideoOverlay,
  type VideoOverlayDimensions,
  type VideoOverlayHandle,
} from '@/features/vfx/components/VideoOverlay'
import { VfxTimeline } from '@/features/vfx/components/VfxTimeline'
import { VideoPlaybackBar } from '@/features/vfx/components/VideoPlaybackBar'
import { VfxPropertiesPopover } from '@/features/vfx/components/VfxPropertiesPopover'
import { VfxVideoProvider } from '@/features/vfx/context/VfxVideoContext'
import { RightPanel } from './RightPanel'
import { ClipsList } from './ClipsList'
import { useDetectionFrames } from '@/features/vfx/hooks/useDetectionFrames'
import { useVfxPersistence } from '@/features/vfx/hooks/useVfxPersistence'
import { useVfxToolStore } from '@/features/vfx/store/vfxToolStore'
import {
  colorWithAlpha,
  makeArrowFromPreview,
  useVfxStore,
} from '@/features/vfx/store/vfxStore'
import {
  interpolateArrowAt,
  upsertArrowKeyframe,
} from '@/features/vfx/lib/interpolation'
import { drawCalibrationOverlay } from '@/features/vfx/drawers/drawCalibrationOverlay'
import {
  drawCalibrationHandles,
  type CalibrationHandle,
} from '@/features/vfx/drawers/drawCalibrationHandles'
import {
  solveHomographyN,
  invert3x3,
  applyHomography,
  type Mat3,
} from '@/features/tracking-ai/utils/homography'
import {
  lookupReference,
  lookupReferenceByField,
  shortReferenceLabel,
  FIELD_REFERENCES,
  FIELD_LENGTH_M,
  FIELD_WIDTH_M,
} from '@/features/tracking-ai/utils/fieldReferences'
import { drawDetection } from '@/features/vfx/drawers/drawDetection'
import { drawHalo } from '@/features/vfx/drawers/drawHalo'
import { drawSpotlight } from '@/features/vfx/drawers/drawSpotlight'
import { strokeArrow } from '@/features/vfx/drawers/drawArrow'
import { strokeDistanceLine } from '@/features/vfx/drawers/drawDistanceLine'
import {
  fieldMeterDistance,
  formatMeters,
} from '@/features/vfx/lib/fieldDistance'
import { strokeLine } from '@/features/vfx/drawers/drawLine'
import { drawCarpetArrow } from '@/features/vfx/drawers/drawCarpetArrow'
import type { DrawContext } from '@/features/vfx/drawers/types'
import { toolFor } from '@/features/vfx/tools'
import { drawSelectionOutline } from '@/features/vfx/drawers/drawSelectionOutline'
import {
  measureTextEffectBbox,
  type TextBbox,
} from '@/features/vfx/drawers/drawText'
import { strokeZone } from '@/features/vfx/drawers/drawZone'
import {
  drawBallTrail,
  BALL_TRAIL_DURATION_MS,
  type BallTrailPoint,
} from '@/features/vfx/drawers/drawBallTrail'
import { hitTestEffects } from '@/features/vfx/lib/hitTest'
import {
  BURN_IN_QUALITY_SETTINGS,
  makeBurnInOverlayDir,
  writeBurnInOverlaySequence,
  type BurnInQualityPreset,
} from '@/features/vfx/lib/burnInExport'
import {
  isEffectVisibleAt,
  type ArrowEffect,
  type Vec2Norm,
} from '@/features/vfx/types'
import { commands } from '@/lib/bindings'
import type { FieldCalibration } from '@/lib/bindings'
import {
  useAutoTrackingPipeline,
  maybeAutoStartAiTracking,
} from '../hooks/useAutoTrackingPipeline'
import { useClipDiscovery } from '../hooks/useClipDiscovery'
import { useTimelineResize } from '../hooks/useTimelineResize'
import { useVideoElementInfo } from '../hooks/useVideoElementInfo'
import type { Clip } from '../types'
import { NPointCalibrationDialog } from '@/features/tracking-ai/components/NPointCalibrationDialog'
import { useCalibrationStore } from '@/shared/stores/calibrationStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useProjectStore } from '@/shared/stores/projectStore'

interface BurnInProgressEvent {
  exportId: string
  phase: 'ffmpeg'
  progress: number
}

/**
 * Apply a new endpoint position to an arrow effect. If the arrow has no
 * keyframes, mutates the static start/end. If keyframes exist, inserts or
 * updates a keyframe at the current video time using the dragged endpoint
 * paired with the other endpoint's interpolated value — that way the user
 * always edits **at the current playhead** instead of accidentally
 * rewriting unrelated samples.
 */
function writeArrowEndpoint(
  arrow: ArrowEffect,
  which: 'start' | 'end',
  newPos: Vec2Norm,
  currentMs: number
): void {
  const hasKeyframes = arrow.keyframes && arrow.keyframes.length > 0
  if (!hasKeyframes) {
    useVfxStore
      .getState()
      .updateEffect(arrow.id, { [which]: newPos } as Partial<ArrowEffect>)
    return
  }
  const interpolated = interpolateArrowAt(arrow, currentMs)
  const sample = {
    tMs: currentMs,
    start: which === 'start' ? newPos : interpolated.start,
    end: which === 'end' ? newPos : interpolated.end,
  }
  const newKeyframes = upsertArrowKeyframe(arrow.keyframes, sample)
  useVfxStore.getState().updateEffect(arrow.id, { keyframes: newKeyframes })
}

/** FIFA pitch corners (TL, TR, BR, BL) in meters — matches FIFA_FIELD_CORNERS
 *  on the Rust side; used to synthesize the inline editor's preview overlay. */
const FIFA_CORNERS: [
  [number, number],
  [number, number],
  [number, number],
  [number, number],
] = [
  [0, 0],
  [FIELD_LENGTH_M, 0],
  [FIELD_LENGTH_M, FIELD_WIDTH_M],
  [0, FIELD_WIDTH_M],
]

/**
 * Build a throwaway `FieldCalibration` from the inline editor's working points
 * so the field overlay follows the dragged handles live (no IPC per
 * pointermove). Only `fieldCorners` + `inverseHomography` are read by
 * `drawCalibrationOverlay`, so a partial object cast is enough. Returns null
 * when there are < 4 points or the solve is degenerate (caller keeps the last
 * good overlay).
 */
/** How much more a hand-corrected point counts than an auto-seeded one in the
 *  homography solve. High enough that a couple of manual drags clearly steer
 *  the fit, low enough that the auto points still stabilise the global pose. */
const MANUAL_POINT_WEIGHT = 80

function previewCalibrationFromWorkingPoints(
  points: readonly {
    pixel: [number, number]
    field: [number, number]
    manual?: boolean
  }[]
): FieldCalibration | null {
  if (points.length < 4) return null
  const weighted = points.map(p => ({
    pixel: p.pixel,
    field: p.field,
    weight: p.manual ? MANUAL_POINT_WEIGHT : 1,
  }))
  const h: Mat3 | null = solveHomographyN(weighted)
  if (!h) return null
  const inv = invert3x3(h)
  if (!inv) return null
  return {
    fieldCorners: FIFA_CORNERS,
    inverseHomography: inv,
  } as unknown as FieldCalibration
}

/**
 * Standalone Telestration window panel.
 *
 * v2.0 VFX workflow:
 *   1. Lists all clips under `<projectDir>/clips/` (produced by Story 3.6
 *      auto-clip pipeline or manual trims).
 *   2. Click a clip thumbnail to enter the edit view with VideoOverlay.
 *   3. Apply VFX, then export with FFmpeg burn-in (future epics).
 *
 * E1.3 wires the rAF overlay loop to a mock detection source; the sidecar
 * (E4) will replace `useDetectionFrames` with real RF-DETR + ByteTrack output.
 * Real VFX tools (halo, arrows, zones) land in E2.
 */
export function TelestrationPanel() {
  const { t } = useTranslation()
  const { projectDir, clips, loading, loadError } = useClipDiscovery()
  const [selectedClip, setSelectedClip] = useState<Clip | null>(null)

  // Persist user-drawn effects (Arrow / Text / Zone) to the project's
  // SQLite — see useVfxPersistence for load / debounced-save / delete /
  // one-shot-clear semantics.
  useVfxPersistence(projectDir, selectedClip?.path ?? null)

  const showBoxes = useVfxToolStore(s => s.showBoxes)
  const showHalo = useVfxToolStore(s => s.showHalo)
  const showSpotlight = useVfxToolStore(s => s.showSpotlight)
  const showBallTrail = useVfxToolStore(s => s.showBallTrail)
  const showDistanceLine = useVfxToolStore(s => s.showDistanceLine)
  const showFieldLines = useVfxToolStore(s => s.showFieldLines)
  const effects = useVfxStore(s => s.effects)
  const selectedTool = useVfxStore(s => s.selectedTool)
  const selectedEffectId = useVfxStore(s => s.selectedEffectId)
  const preview = useVfxStore(s => s.preview)
  const zoneDraft = useVfxStore(s => s.zoneDraft)

  const [pendingText, setPendingText] = useState<{
    pos: Vec2Norm
    clientX: number
    clientY: number
  } | null>(null)
  const [isExportingBurnIn, setIsExportingBurnIn] = useState(false)
  const [burnInProgress, setBurnInProgress] = useState(0)
  const [burnInQuality, setBurnInQuality] =
    useState<BurnInQualityPreset>('balanced')
  const exportIdRef = useRef<string | null>(null)
  const arrowDragRef = useRef<Vec2Norm | null>(null)

  const ballTrailRef = useRef<BallTrailPoint[]>([])
  // Populated during drawFrame so the 'select' tool's pointerdown can do an
  // accurate text bbox hit-test without measuring the canvas twice per frame.
  const textBboxRef = useRef<Map<string, TextBbox>>(new Map())
  // Lets keyboard shortcuts reach the underlying <video> when the canvas is
  // covering native controls in an interactive tool mode. We keep the ref
  // for synchronous handler closures and a state mirror so children (e.g.
  // VfxTimeline) get a stable prop the moment the video element mounts.
  const overlayHandleRef = useRef<VideoOverlayHandle | null>(null)
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null)
  const handleOverlayRef = useCallback((handle: VideoOverlayHandle | null) => {
    overlayHandleRef.current = handle
    setVideoEl(handle?.video ?? null)
  }, [])
  const {
    timelineHeight,
    onResizePointerDown: handleTimelineResizePointerDown,
  } = useTimelineResize()

  // Intrinsic source size (feeds detection normalization + the calibration
  // overlay) and live paused state (gates the inline calibration editor).
  const { videoSize, videoPaused } = useVideoElementInfo(videoEl)

  const [projectId, setProjectId] = useState<string | null>(null)
  const selectedVideoId = selectedClip?.name ?? null
  const { getFrameAt } = useDetectionFrames(selectedClip?.path, {
    sourceVideoSize: videoSize,
    projectId,
    videoId: selectedVideoId,
  })

  // ─── drawFrame state mirror (perf) ────────────────────────────────────
  // `drawFrame` is passed to VideoOverlay's `onFrame`.  VideoOverlay's
  // internal `useEffect([onFrame])` swaps a ref and calls tickOnce on
  // every change — so making `drawFrame` rebuild on every store value
  // would force a tickOnce + render cascade for every mousemove during
  // an arrow drag (preview is updated per pointermove).
  //
  // Solution: read every dynamic input from a single ref, leaving
  // `drawFrame`'s identity stable; the sync effect below pokes
  // tickOnce() so paused frames stay in sync with React state.  The
  // per-mousemove cost drops from "rebuild + onFrameRef swap +
  // tickOnce" to just "ref write + tickOnce".
  const drawStateRef = useRef({
    effects,
    preview,
    zoneDraft,
    selectedEffectId,
    showBoxes,
    showHalo,
    showSpotlight,
    showBallTrail,
    showDistanceLine,
    showFieldLines,
    sourceVideoSize: videoSize,
    getFrameAt,
  })
  useEffect(() => {
    drawStateRef.current = {
      effects,
      preview,
      zoneDraft,
      selectedEffectId,
      showBoxes,
      showHalo,
      showSpotlight,
      showBallTrail,
      showDistanceLine,
      showFieldLines,
      sourceVideoSize: videoSize,
      getFrameAt,
    }
    overlayHandleRef.current?.tickOnce()
  }, [
    effects,
    preview,
    zoneDraft,
    selectedEffectId,
    showBoxes,
    showHalo,
    showSpotlight,
    showBallTrail,
    showDistanceLine,
    showFieldLines,
    videoSize,
    getFrameAt,
  ])

  // Endpoint-drag state for the Select tool when a keyframed arrow is active.
  const endpointDragRef = useRef<{
    effectId: string
    which: 'start' | 'end'
  } | null>(null)
  // Trail belongs to one clip's timeline; reset on clip switch.
  useEffect(() => {
    ballTrailRef.current = []
  }, [selectedClip?.path])

  // Invisible auto-tracking pipeline (Sprint 5.5a) — full state
  // machine lives in `useAutoTrackingPipeline`; this panel only routes
  // its outputs into the calibration dialog and the canvas overlay.
  const autoTracking = useAutoTrackingPipeline({
    projectId,
    videoPath: selectedClip?.path ?? null,
    videoId: selectedVideoId,
  })
  const calibrationRef = autoTracking.calibrationRef
  const manualCalibrationOpen = autoTracking.awaitingManualCalibration
  const setManualCalibrationOpen = autoTracking.setAwaitingManualCalibration

  // Time-interpolated calibration for the overlay: the static `calibrationRef`
  // is one keyframe, but a clip can have several at different times. We refetch
  // the interpolated (4-corner-blended) calibration at the playhead, throttled,
  // so the pitch overlay follows a moving broadcast camera. `?? calibrationRef`
  // keeps the static overlay showing until the first interpolated fetch lands.
  const interpCalibRef = useRef<FieldCalibration | null>(null)
  const calibSyncRef = useRef({ lastFetchAt: 0, lastMs: -1, inFlight: false })
  const syncInterpolatedCalibration = useCallback((currentMs: number) => {
    const sync = calibSyncRef.current
    const now = performance.now()
    if (
      sync.inFlight ||
      now - sync.lastFetchAt < 150 ||
      Math.abs(currentMs - sync.lastMs) < 30
    )
      return
    const project = useProjectStore.getState().currentProject
    const videoId = useCalibrationStore.getState().videoId
    if (!project || !videoId) return
    sync.inFlight = true
    sync.lastFetchAt = now
    sync.lastMs = currentMs
    useCalibrationStore.getState().setCurrentTimeMs(currentMs)
    commands
      .calibrationAtTime(project.id, videoId, currentMs)
      .then(res => {
        if (res.status === 'ok' && res.data) interpCalibRef.current = res.data
      })
      .catch(() => undefined)
      .finally(() => {
        calibSyncRef.current.inFlight = false
      })
  }, [])

  // A finished per-frame field-tracking pass bumps `trackEpoch`. Invalidate the
  // throttled calibration cache + force one redraw so the new dense track shows
  // immediately, even while the video is paused (lastMs gate would skip it).
  const trackEpoch = useCalibrationStore(s => s.trackEpoch)
  useEffect(() => {
    if (trackEpoch === 0) return
    calibSyncRef.current.lastMs = -1
    const video = overlayHandleRef.current?.video
    const ms = Math.max(0, Math.round((video?.currentTime ?? 0) * 1000))
    syncInterpolatedCalibration(ms)
    overlayHandleRef.current?.tickOnce()
  }, [trackEpoch, syncInterpolatedCalibration])

  // Clip switch: drop the previous clip's interpolated overlay cache + throttle
  // gate so its field lines don't ghost onto the new video before the new
  // calibration loads (calibrationRef is cleared by the auto-tracking pipeline;
  // this clears the interpolated companion). Redraw once so the stale overlay
  // disappears immediately even while paused.
  useEffect(() => {
    interpCalibRef.current = null
    calibSyncRef.current = { lastFetchAt: 0, lastMs: -1, inFlight: false }
    overlayHandleRef.current?.tickOnce()
  }, [selectedVideoId])

  // RightPanel's "Manual map" button flips this; we mirror it onto the
  // auto-tracking pipeline's dialog flag so the NPointCalibrationDialog
  // rendering path doesn't need to know about a second trigger source.
  const manualOpenRequested = useCalibrationStore(s => s.manualOpenRequested)
  const clearManualOpenRequest = useCalibrationStore(
    s => s.clearManualOpenRequest
  )
  useEffect(() => {
    if (manualOpenRequested) {
      setManualCalibrationOpen(true)
      clearManualOpenRequest()
    }
  }, [manualOpenRequested, setManualCalibrationOpen, clearManualOpenRequest])

  // ─── Inline calibration editor (P2) ──────────────────────────────────────
  // Editable only while paused with the field overlay on — "auto map 为主,
  // 手动拖点为辅". When `calibActive`, the canvas routes pointer events to the
  // calibration drag/place handlers instead of the (none-selected) VFX tools.
  const calibEditing = showFieldLines && videoPaused && !!videoSize
  const calibActive = calibEditing && selectedTool === 'none'
  // Active drag handle id, mirrored in a ref so the stable drawFrame / pointer
  // handlers read it without re-rendering.
  const calibDragRef = useRef<{ id: string } | null>(null)
  // Handle the cursor is hovering (for highlight + label), in a ref so the
  // stable drawFrame reads it without a render cascade per pointermove.
  const calibHoverRef = useRef<string | null>(null)

  useEffect(() => {
    useCalibrationStore.getState().setEditing(calibEditing)
    if (!calibEditing) {
      // Leaving edit mode: drop any hover highlight + reset the cursor so the
      // grab/crosshair affordance doesn't stick on the native video controls.
      calibHoverRef.current = null
      const canvas = overlayHandleRef.current?.canvas
      if (canvas) canvas.style.cursor = ''
    }
  }, [calibEditing])

  // Redraw when the armed reference changes (RightPanel picker) so the matching
  // handle's highlight updates even though the video is paused (no rAF loop).
  const calibArmedRefId = useCalibrationStore(s => s.armedRefId)
  useEffect(() => {
    overlayHandleRef.current?.tickOnce()
  }, [calibArmedRefId])

  // Redraw when the working-point COUNT changes (place / remove / clear from the
  // RightPanel). Keyed on count, not identity, so dragging an existing handle
  // (count unchanged) doesn't re-render the panel — that path tickOnce()s itself.
  const calibPointCount = useCalibrationStore(
    s => Object.keys(s.workingPoints).length
  )
  useEffect(() => {
    overlayHandleRef.current?.tickOnce()
  }, [calibPointCount])

  // Seed the working correspondence set from the calibration at the current
  // playhead: the exact keyframe if the playhead sits on one, else the
  // interpolated four-corner pose (so dragging/placing here lays down a NEW
  // keyframe at this time). Loaded N-point correspondences persist only field
  // coords, so we key them back to a schematic reference when one matches.
  const seedWorkingPoints = useCallback(async (timeMs: number) => {
    const project = useProjectStore.getState().currentProject
    const vid = useCalibrationStore.getState().videoId
    if (!project || !vid) return
    const exact = await commands.loadCalibration(project.id, vid, timeMs)
    let calib: FieldCalibration | null =
      exact.status === 'ok' ? (exact.data ?? null) : null
    if (!calib) {
      const interp = await commands.calibrationAtTime(project.id, vid, timeMs)
      calib = interp.status === 'ok' ? (interp.data ?? null) : null
    }
    const points: Record<
      string,
      { pixel: [number, number]; field: [number, number] }
    > = {}
    if (calib) {
      const cal = calib
      if (cal.correspondences && cal.correspondences.length > 0) {
        // Real (saved-keyframe) correspondences. Drop the ones whose pixel lands
        // well off-screen: after a camera pan a saved point can sit at x≈-4000,
        // which gives an un-grabbable handle AND (pre-normalization) destabilised
        // the live solve. Keep them only if filtering would leave < 4 points
        // (we still need a solvable set). On-screen points alone re-define the
        // pose well enough to drag.
        const vidEl = overlayHandleRef.current?.video ?? null
        const fw = vidEl?.videoWidth ?? 0
        const fh = vidEl?.videoHeight ?? 0
        const margin = 0.04
        const onScreen = (px: number, py: number) =>
          fw <= 0 ||
          fh <= 0 ||
          (px >= -margin * fw &&
            px <= (1 + margin) * fw &&
            py >= -margin * fh &&
            py <= (1 + margin) * fh)
        const visible = cal.correspondences.filter(c =>
          onScreen(c.pixelXy[0], c.pixelXy[1])
        )
        const seedFrom = visible.length >= 4 ? visible : cal.correspondences
        let autoIdx = 0
        for (const c of seedFrom) {
          const ref = lookupReferenceByField(c.fieldXy)
          const id = ref ? ref.id : `auto-${autoIdx++}`
          points[id] = { pixel: c.pixelXy, field: c.fieldXy }
        }
      } else {
        // Interpolated pose (editing between keyframes): there are no real
        // reference points, and the four FIFA corners often project far
        // off-screen on end-on / zoomed views (e.g. x≈-5000), so seeding
        // them gives un-draggable handles outside the pitch. Instead project
        // the interior atlas landmarks through the inverse-H and keep the
        // ones that land *on screen* — those are the handles the user can
        // actually grab and nudge to lay down a corrected keyframe here.
        const vid2 = overlayHandleRef.current?.video ?? null
        const w = vid2?.videoWidth ?? 0
        const h = vid2?.videoHeight ?? 0
        const inv = cal.inverseHomography as Mat3
        const margin = 0.04 // allow a little outside the frame for edge points
        for (const ref of FIELD_REFERENCES) {
          const [px, py] = applyHomography(inv, ref.field)
          if (!Number.isFinite(px) || !Number.isFinite(py)) continue
          if (w > 0 && h > 0) {
            if (
              px < -margin * w ||
              px > (1 + margin) * w ||
              py < -margin * h ||
              py > (1 + margin) * h
            ) {
              continue
            }
          }
          points[ref.id] = { pixel: [px, py], field: ref.field }
        }
      }
    }
    useCalibrationStore.getState().setWorkingPoints(points)
    overlayHandleRef.current?.tickOnce()
  }, [])

  // Re-seed on edit-begin and on every seek while editing (but never mid-drag,
  // which would clobber the point being moved).
  useEffect(() => {
    if (!calibEditing) return
    const video = overlayHandleRef.current?.video
    const seedNow = () => {
      // Never re-seed mid-drag (clobbers the point being moved) or during a
      // fresh-manual session (would wipe the user's hand-placed points and
      // bring the auto mapping back).
      if (calibDragRef.current) return
      if (useCalibrationStore.getState().manualFromScratch) return
      void seedWorkingPoints(
        Math.max(0, Math.round((video?.currentTime ?? 0) * 1000))
      )
    }
    seedNow()
    video?.addEventListener('seeked', seedNow)
    return () => video?.removeEventListener('seeked', seedNow)
  }, [calibEditing, seedWorkingPoints, selectedVideoId])

  // Persist the working set as a keyframe at the current playhead. Reuses the
  // N-point save (DLT-LSQ, no 4-corner aspect gate). No-op below 4 points.
  const commitCalibration = useCallback(async () => {
    const project = useProjectStore.getState().currentProject
    const vid = useCalibrationStore.getState().videoId
    if (!project || !vid) return
    const wp = useCalibrationStore.getState().workingPoints
    const entries = Object.values(wp)
    if (entries.length < 4) return
    // The save snaps this to an existing keyframe within ~1 frame server-side
    // (so re-correcting the same frame updates it instead of spawning a near-
    // duplicate at a slightly different playhead ms) — see
    // `save_calibration_from_correspondences`.
    const timeMs = Math.max(
      0,
      Math.round((overlayHandleRef.current?.video?.currentTime ?? 0) * 1000)
    )
    const correspondences = entries.map(p => ({
      pixelXy: p.pixel,
      fieldXy: p.field,
    }))
    // Weight hand-corrected points above auto-seeded ones, matching the live
    // weighted preview so the saved homography == what the user was looking at.
    const weights = entries.map(p => (p.manual ? MANUAL_POINT_WEIGHT : 1))
    const saved = await commands.saveCalibrationFromCorrespondences(
      project.id,
      vid,
      timeMs,
      correspondences,
      weights
    )
    if (saved.status === 'ok') {
      calibrationRef.current = saved.data
      // Invalidate the interpolated-overlay cache so the non-editing overlay
      // picks up the new keyframe immediately.
      calibSyncRef.current.lastMs = -1
      // Recompute the clip's overall confidence (hand-corrected frames count as
      // 100%) so the status pill shows the live number instead of a bare ✓ —
      // every handle drag commits, so the pill updates in real time.
      const overallRes = await commands.calibrationOverallConfidence(
        project.id,
        vid
      )
      const overall = overallRes.status === 'ok' ? (overallRes.data ?? 0) : 0
      useCalibrationStore
        .getState()
        .setResolved(saved.data, 'manual', 'manual', overall)
      // A manual correction may have pushed the overall confidence over the
      // bar → re-evaluate and auto-start AI tracking if so (decoupled from
      // clip entry; only fires once and never if already tracked).
      void maybeAutoStartAiTracking({
        projectId: project.id,
        videoId: vid,
        videoPath: `${project.projectDir}/clips/${vid}`,
      })
    } else {
      logger.warn('[calibration] inline save failed', { error: saved.error })
    }
  }, [calibrationRef])

  useEffect(() => {
    if (!projectDir) return
    let cancelled = false
    void (async () => {
      // Reuse the already-open project if the home screen / parent route
      // opened it before this panel mounted. Without this check we'd hit
      // open_project twice (once on the route landing, once here), each
      // re-running gap detection + reloading all tracking frames — wasted
      // IO and a second DuckDB scan that shows up in the logs.
      const existing = useProjectStore.getState().currentProject
      const project =
        existing?.projectDir === projectDir
          ? existing
          : await (async () => {
              const opened = await commands.openProject(projectDir)
              if (opened.status !== 'ok') {
                logger.warn('[telestration] could not resolve project id', {
                  error: opened.error,
                })
                return null
              }
              useProjectStore.getState().setCurrentProject(opened.data)
              return opened.data
            })()
      if (cancelled || !project) return

      const tracking = useTrackingStore.getState()
      // Only reset+reload tracking when switching projects — re-mounting on
      // the same project shouldn't blow away an in-flight tracking job or
      // re-issue the loadAll IPC.
      if (existing?.projectDir !== projectDir) {
        tracking.reset()
        tracking.initFromProject(project)
        await tracking.loadFullTrackingData()
        if (cancelled) return
      }
      setProjectId(project.id)
    })()
    return () => {
      cancelled = true
    }
  }, [projectDir])

  const onManualCalibrationSaved = autoTracking.resumeWithCalibration

  // FFmpeg mux progress (the back 30%) arrives keyed by the active exportId so a
  // stale run can't move the bar.
  useEffect(() => {
    let cancelled = false
    const unlisten = listen<BurnInProgressEvent>(
      'burn-in-export-progress',
      event => {
        if (event.payload.exportId !== exportIdRef.current) return
        setBurnInProgress(70 + event.payload.progress * 0.3)
      }
    )
    return () => {
      cancelled = true
      unlisten.then(dispose => {
        if (cancelled) dispose()
      })
    }
  }, [])

  const drawFrame = useCallback(
    (
      ctx: CanvasRenderingContext2D,
      timeSec: number,
      dims: VideoOverlayDimensions
    ) => {
      // Snapshot the entire dynamic draw state for this frame.  Reading
      // from the ref (not closures) is what lets this callback be stable
      // — see the comment block at `drawStateRef` for the why.
      const {
        effects,
        preview,
        zoneDraft,
        selectedEffectId,
        showBoxes,
        showHalo,
        showSpotlight,
        showBallTrail,
        showDistanceLine,
        showFieldLines,
        sourceVideoSize,
        getFrameAt,
      } = drawStateRef.current
      const frame = getFrameAt(timeSec)
      const trail = ballTrailRef.current

      // Calibration overlay sits BENEATH the player visualizations so
      // halos/boxes paint on top of the pitch lines — same visual stack
      // a broadcast graphics package would use. Routed through
      // drawStateRef.sourceVideoSize because reading videoEl directly
      // here would freeze the closure on the initial-render `null`.
      if (showFieldLines && sourceVideoSize) {
        const calibState = useCalibrationStore.getState()
        if (calibState.editing) {
          // Inline editor: overlay follows the (unsaved) working points live,
          // and the reference points render as draggable handles on top.
          const entries = Object.values(calibState.workingPoints)
          const preview = previewCalibrationFromWorkingPoints(entries)
          // In a fresh-manual session the auto mapping is intentionally hidden
          // until the user's own points (≥4) define a homography — don't fall
          // back to the interpolated / auto calibration.
          const calib =
            preview ??
            (calibState.manualFromScratch
              ? null
              : (interpCalibRef.current ?? calibrationRef.current))
          if (calib) drawCalibrationOverlay(ctx, calib, sourceVideoSize, dims)
          const handles: CalibrationHandle[] = Object.entries(
            calibState.workingPoints
          ).map(([id, p]) => ({
            id,
            sourceXy: p.pixel,
            label: shortReferenceLabel(id),
            manual: p.manual,
          }))
          // The dragged handle stays "hovered" (highlighted + labelled) for the
          // duration of the drag; otherwise it's whatever the cursor is over.
          const hoveredId = calibDragRef.current?.id ?? calibHoverRef.current
          drawCalibrationHandles(
            ctx,
            handles,
            calibState.armedRefId,
            sourceVideoSize,
            dims,
            hoveredId
          )
        } else {
          syncInterpolatedCalibration(Math.max(0, Math.round(timeSec * 1000)))
          const calib = interpCalibRef.current ?? calibrationRef.current
          if (calib) drawCalibrationOverlay(ctx, calib, sourceVideoSize, dims)
        }
      }

      // Maintain ball-trail ring buffer. Clear on backward seek so the line
      // doesn't connect across an unrelated jump in time.
      if (frame) {
        const last = trail[trail.length - 1]
        if (last && frame.tsMs <= last.tsMs) trail.length = 0
        const ball = frame.detections.find(d => d.cls === 'ball')
        if (ball) {
          trail.push({
            tsMs: frame.tsMs,
            x: ball.bbox[0] + ball.bbox[2] / 2,
            y: ball.bbox[1] + ball.bbox[3] / 2,
          })
          // Drop expired samples in one shifted-window pass instead of
          // repeated `Array.shift()` — shift is O(n) so the loop was
          // O(n²) at 60 fps with a long trail.  Find the first
          // non-expired index, then splice the prefix in one go.
          const cutoff = frame.tsMs - BALL_TRAIL_DURATION_MS
          let drop = 0
          while (drop < trail.length) {
            const head = trail[drop]
            if (!head || head.tsMs >= cutoff) break
            drop++
          }
          if (drop > 0) trail.splice(0, drop)
        }
      }

      // Draw order: spotlight (background veil), trail, halo, then debug
      // boxes on top so labels remain readable.
      if (frame && showSpotlight) {
        const targets = frame.detections.filter(
          d => d.cls === 'player' || d.cls === 'goalkeeper'
        )
        drawSpotlight(ctx, targets, dims)
      }
      if (showBallTrail) drawBallTrail(ctx, trail, dims)
      if (frame && showHalo) {
        for (const det of frame.detections) drawHalo(ctx, det, dims)
      }
      if (frame && showBoxes) {
        for (const det of frame.detections) drawDetection(ctx, det, dims)
      }

      // Distance line — auto-pick the two closest players and label the real
      // on-field gap. "Closest" is measured in metres when the clip is
      // calibrated (so a far pair that merely looks tight on screen doesn't
      // win); uncalibrated it falls back to screen distance with no label.
      if (frame && showDistanceLine) {
        const players = frame.detections.filter(
          d => d.cls === 'player' || d.cls === 'goalkeeper'
        )
        const calib = interpCalibRef.current ?? calibrationRef.current
        let closestA: Vec2Norm | null = null
        let closestB: Vec2Norm | null = null
        let closestMetric = Infinity
        let closestMeters: number | null = null
        for (let i = 0; i < players.length; i++) {
          const pa = players[i]
          if (!pa) continue
          const a: Vec2Norm = [
            pa.bbox[0] + pa.bbox[2] / 2,
            pa.bbox[1] + pa.bbox[3],
          ]
          for (let j = i + 1; j < players.length; j++) {
            const pb = players[j]
            if (!pb) continue
            const b: Vec2Norm = [
              pb.bbox[0] + pb.bbox[2] / 2,
              pb.bbox[1] + pb.bbox[3],
            ]
            const meters = fieldMeterDistance(a, b, calib, sourceVideoSize)
            const metric = meters ?? Math.hypot(b[0] - a[0], b[1] - a[1])
            if (metric < closestMetric) {
              closestMetric = metric
              closestA = a
              closestB = b
              closestMeters = meters
            }
          }
        }
        if (closestA && closestB) {
          strokeDistanceLine(
            ctx,
            closestA,
            closestB,
            dims,
            undefined,
            closestMeters != null ? formatMeters(closestMeters) : null
          )
        }
      }

      // Build a single DrawContext per frame — every effect drawer
      // reads the same view of (video, calibration, currentMs, dims).
      const currentMs = timeSec * 1000
      const dctx: DrawContext = {
        dims,
        currentMs,
        video: overlayHandleRef.current?.video ?? null,
        calibration: calibrationRef.current,
      }

      // User-drawn VFX effects (E2-β/γ) — on top of auto layers so analyst
      // marks always remain visible. Filtered by per-effect time window
      // (E3-α); effects with no start/end bounds are always visible. Text
      // bboxes are snapshotted into a ref so the 'select' tool can
      // hit-test without re-measuring.
      textBboxRef.current.clear()
      for (const effect of effects) {
        if (!isEffectVisibleAt(effect, currentMs)) continue
        toolFor(effect).draw(ctx, effect, dctx)
        // Text is the one drawer whose render output (bbox) the rest of
        // the pipeline reads back — capture it here so it stays close
        // to the draw call that produced it.
        if (effect.kind === 'text') {
          textBboxRef.current.set(
            effect.id,
            measureTextEffectBbox(ctx, effect, dims)
          )
        }
      }
      if (preview) {
        const PREVIEW_COLOR = 'rgba(250, 204, 21, 0.55)'
        const PREVIEW_WIDTH = 3
        if (preview.kind === 'arrow') {
          strokeArrow(
            ctx,
            {
              start: preview.start,
              end: preview.end,
              color: PREVIEW_COLOR,
              width: PREVIEW_WIDTH,
            },
            dims
          )
        } else if (preview.kind === 'line') {
          strokeLine(
            ctx,
            {
              start: preview.start,
              end: preview.end,
              color: PREVIEW_COLOR,
              width: PREVIEW_WIDTH,
            },
            dims
          )
        } else if (preview.kind === 'arrow3d') {
          // Reuse the effect drawer with a synthesized "preview effect" so
          // the homography projection path matches what'll commit on
          // pointer-up — no second copy of the math to drift apart.
          drawCarpetArrow(
            ctx,
            {
              id: 'preview',
              kind: 'arrow3d',
              start: preview.start,
              end: preview.end,
              color: PREVIEW_COLOR,
              shaftWidthM: useVfxStore.getState().defaults.arrow3d.shaftWidthM,
            },
            dctx
          )
        } else {
          // Live metre readout while dragging, matching the committed effect.
          const src = dctx.video
            ? { width: dctx.video.videoWidth, height: dctx.video.videoHeight }
            : null
          const m = fieldMeterDistance(
            preview.start,
            preview.end,
            dctx.calibration,
            src
          )
          strokeDistanceLine(
            ctx,
            preview.start,
            preview.end,
            dims,
            undefined,
            m != null ? formatMeters(m) : null
          )
        }
      }

      // Selection outline (E2-γ.3 / E3-β) — always drawn on top of the
      // effects themselves so it isn't occluded by neighbours. The
      // currentMs lets the outline track interpolated arrow positions.
      if (selectedEffectId) {
        const selected = effects.find(e => e.id === selectedEffectId)
        if (selected) {
          drawSelectionOutline(ctx, selected, dctx, textBboxRef.current)
        }
      }

      // Zone draft preview — lower-opacity fill, vertex dots, dashed tail
      // to the live cursor.
      if (zoneDraft && zoneDraft.points.length > 0) {
        const { defaults } = useVfxStore.getState()
        const draftHex = defaults.color
        const draftAlpha = defaults.zone.fillAlpha
        const draftStroke = colorWithAlpha(draftHex, 0.95)
        const draftFill = colorWithAlpha(draftHex, draftAlpha * 0.6)
        strokeZone(
          ctx,
          {
            points: zoneDraft.points,
            fill: draftFill,
            stroke: draftStroke,
            strokeWidth: 2,
          },
          dims
        )
        ctx.save()
        ctx.fillStyle = draftStroke
        for (const p of zoneDraft.points) {
          ctx.beginPath()
          ctx.arc(p[0] * dims.width, p[1] * dims.height, 4, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.restore()
        const last = zoneDraft.points[zoneDraft.points.length - 1]
        if (zoneDraft.cursor && last) {
          ctx.save()
          ctx.strokeStyle = draftStroke
          ctx.lineWidth = 1.5
          ctx.setLineDash([5, 4])
          ctx.beginPath()
          ctx.moveTo(last[0] * dims.width, last[1] * dims.height)
          ctx.lineTo(
            zoneDraft.cursor[0] * dims.width,
            zoneDraft.cursor[1] * dims.height
          )
          ctx.stroke()
          ctx.restore()
        }
      }
    },
    // All dynamic inputs flow through `drawStateRef.current` so this
    // callback's identity stays stable across re-renders — that's what
    // prevents VideoOverlay's `useEffect([onFrame])` from firing on
    // every pointermove during a drag.  `calibrationRef` is a stable
    // ref object so its inclusion is a no-op at runtime; it's only
    // here to satisfy exhaustive-deps now that the ref comes from the
    // useAutoTrackingPipeline hook rather than a local useRef call.
    // `syncInterpolatedCalibration` is a stable useCallback([]) — listed for
    // exhaustive-deps without causing drawFrame to rebuild.
    [calibrationRef, syncInterpolatedCalibration]
  )

  const toNormalized = (e: {
    clientX: number
    clientY: number
    currentTarget: HTMLCanvasElement
  }): Vec2Norm => {
    const rect = e.currentTarget.getBoundingClientRect()
    return [
      Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    ] as const
  }

  // Canvas client coords → source-video pixels (the calibration coord system).
  const toSourcePx = (e: {
    clientX: number
    clientY: number
    currentTarget: HTMLCanvasElement
  }): [number, number] => {
    const [nx, ny] = toNormalized(e)
    const w = videoSize?.width ?? 1
    const h = videoSize?.height ?? 1
    return [nx * w, ny * h]
  }

  // Hit-test the working-point handles; returns the closest id within the CSS
  // pixel threshold, or null. Mirrors the arrow-handle affordance.
  const CALIB_HANDLE_HIT_CSS = 14
  const hitTestCalibHandle = (
    e: React.PointerEvent<HTMLCanvasElement>
  ): string | null => {
    if (!videoSize) return null
    const rect = e.currentTarget.getBoundingClientRect()
    const px = e.clientX - rect.left
    const py = e.clientY - rect.top
    const scaleX = rect.width / videoSize.width
    const scaleY = rect.height / videoSize.height
    let best: string | null = null
    let bestDist = CALIB_HANDLE_HIT_CSS
    for (const [id, p] of Object.entries(
      useCalibrationStore.getState().workingPoints
    )) {
      const d = Math.hypot(p.pixel[0] * scaleX - px, p.pixel[1] * scaleY - py)
      if (d < bestDist) {
        bestDist = d
        best = id
      }
    }
    return best
  }

  const handleCalibrationPointerDown = (
    e: React.PointerEvent<HTMLCanvasElement>
  ) => {
    if (e.button !== 0) return
    const store = useCalibrationStore.getState()
    const hitId = hitTestCalibHandle(e)
    if (hitId) {
      calibDragRef.current = { id: hitId }
      e.currentTarget.setPointerCapture(e.pointerId)
      return
    }
    // Nothing under the cursor → place the armed reference here.
    const armed = store.armedRefId
    if (armed) {
      const ref = lookupReference(armed)
      if (!ref) return
      store.placeWorkingPoint(armed, toSourcePx(e), ref.field)
      overlayHandleRef.current?.tickOnce()
      if (
        Object.keys(useCalibrationStore.getState().workingPoints).length >= 4
      ) {
        void commitCalibration()
      }
    }
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (calibActive) {
      handleCalibrationPointerDown(e)
      return
    }
    if (e.button !== 0) return
    if (
      selectedTool === 'arrow' ||
      selectedTool === 'line' ||
      selectedTool === 'distanceLine' ||
      selectedTool === 'arrow3d'
    ) {
      const start = toNormalized(e)
      arrowDragRef.current = start
      e.currentTarget.setPointerCapture(e.pointerId)
      useVfxStore
        .getState()
        .setPreview({ kind: selectedTool, start, end: start })
      return
    }
    if (selectedTool === 'magnifier') {
      // Magnifier is a one-click placement, not a drag — radius/zoom come
      // from the store defaults and can be tweaked in the Properties panel.
      const center = toNormalized(e)
      const { defaults } = useVfxStore.getState()
      useVfxStore.getState().addEffect({
        id: crypto.randomUUID(),
        kind: 'magnifier',
        center,
        radius: defaults.magnifier.radius,
        zoom: defaults.magnifier.zoom,
        border: defaults.color,
      })
      return
    }
    if (selectedTool === 'zone') {
      useVfxStore.getState().addZonePoint(toNormalized(e))
      return
    }
    if (selectedTool === 'select') {
      const rect = e.currentTarget.getBoundingClientRect()
      const point = toNormalized(e)
      const dimsApprox = {
        width: rect.width,
        height: rect.height,
        dpr: window.devicePixelRatio || 1,
      }

      // Endpoint-drag affordance: a click on (or very near) one of the
      // handles of the currently selected arrow starts an endpoint drag
      // instead of a hit-test. Threshold matches the visual handle radius
      // with a small click-forgiveness margin.
      if (selectedEffectId) {
        const selected = effects.find(eff => eff.id === selectedEffectId)
        if (selected && selected.kind === 'arrow') {
          const currentMs =
            (overlayHandleRef.current?.video?.currentTime ?? 0) * 1000
          const { start, end } = interpolateArrowAt(selected, currentMs)
          const sx = (point[0] - start[0]) * dimsApprox.width
          const sy = (point[1] - start[1]) * dimsApprox.height
          const ex = (point[0] - end[0]) * dimsApprox.width
          const ey = (point[1] - end[1]) * dimsApprox.height
          const sd = Math.hypot(sx, sy)
          const ed = Math.hypot(ex, ey)
          const HANDLE_HIT_CSS = 14
          if (sd < HANDLE_HIT_CSS && sd <= ed) {
            endpointDragRef.current = {
              effectId: selected.id,
              which: 'start',
            }
            e.currentTarget.setPointerCapture(e.pointerId)
            return
          }
          if (ed < HANDLE_HIT_CSS) {
            endpointDragRef.current = { effectId: selected.id, which: 'end' }
            e.currentTarget.setPointerCapture(e.pointerId)
            return
          }
        }
      }

      const hit = hitTestEffects(
        effects,
        point,
        dimsApprox,
        textBboxRef.current,
        12
      )
      useVfxStore.getState().selectEffect(hit?.id ?? null)
    }
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (calibDragRef.current) {
      useCalibrationStore
        .getState()
        .moveWorkingPoint(calibDragRef.current.id, toSourcePx(e))
      e.currentTarget.style.cursor = 'grabbing'
      overlayHandleRef.current?.tickOnce()
      return
    }
    // Calibration edit (no drag): track the hovered handle for highlight +
    // label, and reflect grab/place affordances in the cursor.
    if (calibActive) {
      const hit = hitTestCalibHandle(e)
      if (hit !== calibHoverRef.current) {
        calibHoverRef.current = hit
        overlayHandleRef.current?.tickOnce()
      }
      const armed = useCalibrationStore.getState().armedRefId
      e.currentTarget.style.cursor = hit
        ? 'grab'
        : armed
          ? 'crosshair'
          : 'default'
      return
    }
    if (endpointDragRef.current) {
      const drag = endpointDragRef.current
      const point = toNormalized(e)
      const arrow = effects.find(eff => eff.id === drag.effectId)
      if (!arrow || arrow.kind !== 'arrow') return
      const currentMs =
        (overlayHandleRef.current?.video?.currentTime ?? 0) * 1000
      writeArrowEndpoint(arrow, drag.which, point, currentMs)
      return
    }
    if (
      (selectedTool === 'arrow' ||
        selectedTool === 'line' ||
        selectedTool === 'distanceLine' ||
        selectedTool === 'arrow3d') &&
      arrowDragRef.current
    ) {
      useVfxStore.getState().setPreview({
        kind: selectedTool,
        start: arrowDragRef.current,
        end: toNormalized(e),
      })
    } else if (selectedTool === 'zone') {
      useVfxStore.getState().setZoneCursor(toNormalized(e))
    }
  }

  // Zone mode: Enter commits the polygon (≥3 points). Esc handling is unified
  // in the tool-Esc effect below.
  useEffect(() => {
    if (selectedTool !== 'zone') return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      e.preventDefault()
      useVfxStore.getState().commitZone()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [selectedTool])

  // Select mode: Delete/Backspace removes the highlighted effect. Esc is
  // handled by the unified tool-Esc effect below. Skip when typing in an
  // Input/Textarea (e.g. editing a text label in the Properties popover).
  useEffect(() => {
    if (!selectedEffectId) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      e.preventDefault()
      useVfxStore.getState().removeEffect(selectedEffectId)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [selectedEffectId])

  // Unified Esc behaviour while a tool is active. Priority:
  //   1. cancel in-progress zone draft
  //   2. clear effect selection
  //   3. exit tool mode entirely (so native video controls become clickable)
  useEffect(() => {
    if (selectedTool === 'none') return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      const state = useVfxStore.getState()
      e.preventDefault()
      if (
        selectedTool === 'zone' &&
        state.zoneDraft &&
        state.zoneDraft.points.length > 0
      ) {
        state.cancelZone()
      } else if (selectedTool === 'select' && state.selectedEffectId) {
        state.selectEffect(null)
      } else {
        state.setTool('none')
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [selectedTool])

  // Spacebar toggles play/pause regardless of which tool is active — the
  // canvas otherwise swallows clicks on the native <video> controls. Skipped
  // while editing a text label so spacebar still types a literal space.
  useEffect(() => {
    if (!selectedClip) return
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      const video = overlayHandleRef.current?.video
      if (!video) return
      e.preventDefault()
      if (video.paused || video.ended) {
        video.play().catch(() => {
          /* autoplay or focus-related rejection — safe to ignore */
        })
      } else {
        video.pause()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [selectedClip])

  // ⌘Z / ⌘⇧Z (Ctrl on non-Mac) → undo / redo VFX history. Skips when
  // typing in an Input/Textarea so the browser's native text undo keeps
  // working in the Properties popover and the inline text-effect editor.
  useEffect(() => {
    if (!selectedClip) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'z' && e.key !== 'Z') return
      if (!(e.metaKey || e.ctrlKey)) return
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      e.preventDefault()
      if (e.shiftKey) {
        useVfxStore.getState().redo()
      } else {
        useVfxStore.getState().undo()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [selectedClip])

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (calibDragRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId)
      } catch {
        // pointer may already be released
      }
      calibDragRef.current = null
      // Still hovering the just-dropped handle → show the grab cursor.
      e.currentTarget.style.cursor = 'grab'
      void commitCalibration()
      return
    }
    if (endpointDragRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId)
      } catch {
        // ignore — pointer may already be released
      }
      endpointDragRef.current = null
      return
    }
    if (
      selectedTool !== 'arrow' &&
      selectedTool !== 'line' &&
      selectedTool !== 'distanceLine' &&
      selectedTool !== 'arrow3d'
    )
      return
    if (!arrowDragRef.current) return
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      // pointer may have been released already (e.g. lost capture on
      // window-blur) — releasing again throws InvalidStateError
    }
    const start = arrowDragRef.current
    const end = toNormalized(e)
    const committingTool = selectedTool
    arrowDragRef.current = null
    useVfxStore.getState().setPreview(null)
    // Reject micro-drags that are almost certainly stray clicks.
    const distance = Math.hypot(end[0] - start[0], end[1] - start[1])
    if (distance <= 0.005) return
    if (committingTool === 'arrow') {
      useVfxStore
        .getState()
        .addEffect(makeArrowFromPreview({ kind: 'arrow', start, end }))
      return
    }
    if (committingTool === 'line') {
      const { defaults } = useVfxStore.getState()
      useVfxStore.getState().addEffect({
        id: crypto.randomUUID(),
        kind: 'line',
        start,
        end,
        color: defaults.color,
        width: defaults.arrow.width,
        style: 'solid',
      })
      return
    }
    if (committingTool === 'arrow3d') {
      const { defaults } = useVfxStore.getState()
      useVfxStore.getState().addEffect({
        id: crypto.randomUUID(),
        kind: 'arrow3d',
        start,
        end,
        color: defaults.color,
        shaftWidthM: defaults.arrow3d.shaftWidthM,
      })
      return
    }
    // distanceLine
    useVfxStore.getState().addEffect({
      id: crypto.randomUUID(),
      kind: 'distanceLine',
      a: start,
      b: end,
    })
  }

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (selectedTool !== 'text') return
    setPendingText({
      pos: toNormalized(e),
      clientX: e.clientX,
      clientY: e.clientY,
    })
  }

  const commitPendingText = (value: string) => {
    if (!pendingText) return
    const trimmed = value.trim()
    if (trimmed) {
      const { defaults } = useVfxStore.getState()
      useVfxStore.getState().addEffect({
        id: crypto.randomUUID(),
        kind: 'text',
        pos: pendingText.pos,
        text: trimmed,
        color: defaults.color,
        fontSize: defaults.text.fontSize,
      })
    }
    setPendingText(null)
  }

  // Burn-in export lives inline (not a hook): its `drawFrame` painter closes
  // over the canvas/calibration refs this component mutates, and the React
  // Compiler forbids those refs from flowing into a custom hook's arguments.
  const handleExportBurnIn = async () => {
    if (!selectedClip || !projectDir || isExportingBurnIn) return
    const video = overlayHandleRef.current?.video
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) {
      toast.error(t('telestration.export.metadataMissing'))
      return
    }
    if (video.videoWidth <= 0 || video.videoHeight <= 0) {
      toast.error(t('telestration.export.metadataMissing'))
      return
    }

    const savePath = await save({
      defaultPath: selectedClip.name.replace(/\.[^.]+$/, '_burn_in.mp4'),
      filters: [{ name: 'MP4 Video', extensions: ['mp4'] }],
    })
    if (!savePath) return

    setIsExportingBurnIn(true)
    setBurnInProgress(0)
    const exportId = crypto.randomUUID()
    exportIdRef.current = exportId
    const quality = burnInQuality
    const { fps } = BURN_IN_QUALITY_SETTINGS[quality]
    let overlayDir: string | null = null
    try {
      overlayDir = await makeBurnInOverlayDir(projectDir, selectedClip.path)
      await writeBurnInOverlaySequence({
        overlayDir,
        durationSec: video.duration,
        fps,
        width: video.videoWidth,
        height: video.videoHeight,
        drawFrame,
        onProgress: pct => setBurnInProgress(Math.min(70, pct * 0.7)),
      })
      const result = await commands.exportBurnInVideo({
        inputPath: selectedClip.path,
        outputPath: savePath,
        overlayDir,
        fps,
        durationSec: video.duration,
        quality,
        exportId,
      })
      if (result.status === 'error') {
        throw new Error(result.error?.message ?? String(result.error))
      }
      setBurnInProgress(100)
      toast.success(t('telestration.export.completed'))
    } catch (err) {
      logger.error('[telestration] burn-in export failed', { error: err })
      toast.error(t('telestration.export.failed'), {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      if (overlayDir) {
        const cleanupResult = await commands.cleanupBurnInOverlayDir(overlayDir)
        if (cleanupResult.status === 'error') {
          logger.warn('[telestration] failed to clean burn-in overlay dir', {
            error: cleanupResult.error,
            overlayDir,
          })
        }
      }
      exportIdRef.current = null
      setIsExportingBurnIn(false)
    }
  }

  // ── Combined view: ClipsList | editor | (RightPanel) ────────────────────
  return (
    <VfxVideoProvider value={videoEl}>
      <div className="flex h-full w-full flex-col bg-zinc-950 text-zinc-200">
        <ResizablePanelGroup direction="horizontal" className="flex-1">
          <ResizablePanel
            defaultSize={18}
            minSize={0}
            maxSize={36}
            className="bg-zinc-950"
          >
            <ClipsList
              clips={clips}
              selectedPath={selectedClip?.path ?? null}
              onSelect={setSelectedClip}
              loading={loading}
              loadError={loadError}
              projectDir={projectDir}
            />
          </ResizablePanel>

          <ResizableHandle withHandle className="bg-zinc-800" />

          <ResizablePanel defaultSize={82} minSize={40}>
            {selectedClip ? (
              <div className="flex h-full w-full flex-col">
                <EditorHeader
                  burnInQuality={burnInQuality}
                  onBurnInQualityChange={setBurnInQuality}
                  isExportingBurnIn={isExportingBurnIn}
                  burnInProgress={burnInProgress}
                  onExportBurnIn={() => void handleExportBurnIn()}
                />
                <div className="flex flex-1 overflow-hidden">
                  <div className="flex flex-1 flex-col overflow-hidden">
                    <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-black">
                      <VideoOverlay
                        ref={handleOverlayRef}
                        src={convertFileSrc(selectedClip.path)}
                        onFrame={drawFrame}
                        interactive={selectedTool !== 'none' || calibActive}
                        onPointerDown={handlePointerDown}
                        onPointerMove={handlePointerMove}
                        onPointerUp={handlePointerUp}
                        onClick={handleCanvasClick}
                        controls={false}
                        className="max-h-full"
                      />
                      {zoneDraft && zoneDraft.points.length > 0 && (
                        <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 rounded bg-zinc-900/85 px-3 py-1 text-xs text-zinc-200 shadow">
                          {t('telestration.vfx.finishZone')}
                        </div>
                      )}
                    </div>
                    <VideoPlaybackBar video={videoEl} />
                  </div>
                  <RightPanel />
                </div>

                <div
                  className="shrink-0 overflow-hidden"
                  style={{ height: timelineHeight }}
                >
                  <div
                    role="separator"
                    aria-orientation="horizontal"
                    aria-label={t('telestration.timeline.resize')}
                    title={t('telestration.timeline.resize')}
                    onPointerDown={handleTimelineResizePointerDown}
                    className="relative flex h-px cursor-ns-resize items-center justify-center bg-zinc-800 after:absolute after:top-1/2 after:left-0 after:h-2 after:w-full after:-translate-y-1/2"
                  >
                    <div className="bg-border z-10 flex h-3 w-4 items-center justify-center rounded-xs border">
                      <GripVerticalIcon className="size-2.5 rotate-90" />
                    </div>
                  </div>
                  <div className="h-[calc(100%-1px)] min-h-0">
                    <VfxTimeline
                      video={videoEl}
                      effects={effects}
                      selectedEffectId={selectedEffectId}
                    />
                  </div>
                </div>
              </div>
            ) : (
              <EditorEmpty hint={t('telestration.selectClipHint')} />
            )}
          </ResizablePanel>
        </ResizablePanelGroup>

        {pendingText && (
          <input
            type="text"
            autoFocus
            placeholder={t('telestration.vfx.textPlaceholder')}
            onKeyDown={e => {
              if (e.key === 'Enter') e.currentTarget.blur()
              else if (e.key === 'Escape') setPendingText(null)
            }}
            onBlur={e => commitPendingText(e.currentTarget.value)}
            style={{
              position: 'fixed',
              left: pendingText.clientX,
              top: pendingText.clientY - 14,
              zIndex: 50,
            }}
            className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm text-zinc-100 shadow-lg outline-none focus:border-amber-400"
          />
        )}

        {/* The auto-tracking effect opens this when auto-calibration fails
            or returns low confidence. Rendered at panel level so both the
            selected-clip and empty states have a host for the dialog. */}
        {projectId && selectedVideoId ? (
          <NPointCalibrationDialog
            open={manualCalibrationOpen}
            onOpenChange={setManualCalibrationOpen}
            projectId={projectId}
            videoId={selectedVideoId}
            videoEl={videoEl}
            onSaved={onManualCalibrationSaved}
          />
        ) : null}
      </div>
    </VfxVideoProvider>
  )
}

/**
 * Slim top header for the editor view. Mirrors the ClipsList header height
 * (py-1.5 + h-6 buttons ≈ 28 px) so the left and middle panels share a
 * single horizontal rhythm. Houses Undo / Redo for now; future room for
 * mode toggles ("Sharing", "Present") if we go full LiveTagPro.
 */
interface EditorHeaderProps {
  burnInQuality: BurnInQualityPreset
  onBurnInQualityChange: (quality: BurnInQualityPreset) => void
  isExportingBurnIn: boolean
  burnInProgress: number
  onExportBurnIn: () => void
}

function EditorHeader({
  burnInQuality,
  onBurnInQualityChange,
  isExportingBurnIn,
  burnInProgress,
  onExportBurnIn,
}: EditorHeaderProps) {
  const { t } = useTranslation()
  const canUndo = useVfxStore(s => s.past.length > 0)
  const canRedo = useVfxStore(s => s.future.length > 0)
  const selectedTool = useVfxStore(s => s.selectedTool)
  const hasEffects = useVfxStore(s => s.effects.length > 0)
  const selectActive = selectedTool === 'select'

  return (
    <header className="grid h-9 grid-cols-[minmax(0,1fr)_15rem] border-b border-zinc-800 bg-zinc-950">
      <div className="flex min-w-0 items-center justify-between gap-2 px-2">
        <div className="flex items-center gap-0.5">
          <HistoryButton
            icon={Undo2}
            title={t('telestration.editor.undo')}
            disabled={!canUndo}
            onClick={() => useVfxStore.getState().undo()}
          />
          <HistoryButton
            icon={Redo2}
            title={t('telestration.editor.redo')}
            disabled={!canRedo}
            onClick={() => useVfxStore.getState().redo()}
          />
        </div>

        <div className="flex items-center gap-1">
          <HeaderToolButton
            icon={isExportingBurnIn ? Loader2 : Share}
            title={t('telestration.export.burnIn')}
            active={isExportingBurnIn}
            disabled={isExportingBurnIn}
            spin={isExportingBurnIn}
            onClick={onExportBurnIn}
          />
          <select
            value={burnInQuality}
            onChange={e =>
              onBurnInQualityChange(e.target.value as BurnInQualityPreset)
            }
            disabled={isExportingBurnIn}
            aria-label={t('telestration.export.quality')}
            title={
              isExportingBurnIn
                ? `${t('telestration.export.burnIn')} ${Math.round(burnInProgress)}%`
                : t('telestration.export.quality')
            }
            className="h-6 w-24 cursor-pointer rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 hover:bg-zinc-900 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <option value="fast">{t('telestration.export.qualityFast')}</option>
            <option value="balanced">
              {t('telestration.export.qualityBalanced')}
            </option>
            <option value="highQuality">
              {t('telestration.export.qualityHigh')}
            </option>
          </select>
        </div>
      </div>

      <div className="flex items-center gap-0.5 border-l border-zinc-800 px-2">
        <HeaderToolButton
          icon={MousePointer2}
          title={t('telestration.vfx.select')}
          active={selectActive}
          onClick={() =>
            useVfxStore.getState().setTool(selectActive ? 'none' : 'select')
          }
        />
        <HeaderToolButton
          icon={Minus}
          title={t('telestration.vfx.line')}
          active={selectedTool === 'line'}
          onClick={() =>
            useVfxStore
              .getState()
              .setTool(selectedTool === 'line' ? 'none' : 'line')
          }
        />
        <HeaderToolButton
          icon={Ruler}
          title={t('telestration.vfx.distanceLineTool')}
          active={selectedTool === 'distanceLine'}
          onClick={() =>
            useVfxStore
              .getState()
              .setTool(
                selectedTool === 'distanceLine' ? 'none' : 'distanceLine'
              )
          }
        />
        <HeaderToolButton
          icon={Search}
          title={t('telestration.vfx.magnifier')}
          active={selectedTool === 'magnifier'}
          onClick={() =>
            useVfxStore
              .getState()
              .setTool(selectedTool === 'magnifier' ? 'none' : 'magnifier')
          }
        />
        <HeaderToolButton
          icon={Move3d}
          title={t('telestration.vfx.arrow3d')}
          active={selectedTool === 'arrow3d'}
          onClick={() =>
            useVfxStore
              .getState()
              .setTool(selectedTool === 'arrow3d' ? 'none' : 'arrow3d')
          }
        />
        <VfxPropertiesPopover />
        <HeaderToolButton
          icon={Trash2}
          title={t('telestration.vfx.clear')}
          disabled={!hasEffects}
          onClick={() => useVfxStore.getState().clearAll()}
        />
      </div>
    </header>
  )
}

interface HistoryButtonProps {
  icon: typeof Undo2
  title: string
  disabled: boolean
  onClick: () => void
}

function HistoryButton({
  icon: Icon,
  title,
  disabled,
  onClick,
}: HistoryButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      className={cn(
        'inline-flex h-6 w-6 items-center justify-center rounded transition-colors',
        'text-zinc-500 hover:bg-zinc-900 hover:text-zinc-100',
        'disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-zinc-500'
      )}
    >
      <Icon className="h-3.5 w-3.5" />
    </button>
  )
}

interface HeaderToolButtonProps {
  icon: typeof Undo2
  title: string
  active?: boolean
  disabled?: boolean
  spin?: boolean
  onClick: () => void
}

function HeaderToolButton({
  icon: Icon,
  title,
  active,
  disabled,
  spin,
  onClick,
}: HeaderToolButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      aria-pressed={active}
      className={cn(
        'inline-flex h-6 w-6 items-center justify-center rounded transition-colors',
        active
          ? 'bg-zinc-800 text-zinc-100'
          : 'text-zinc-500 hover:bg-zinc-900 hover:text-zinc-100',
        'disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent'
      )}
    >
      <Icon className={cn('h-3.5 w-3.5', spin && 'animate-spin')} />
    </button>
  )
}

function EditorEmpty({ hint }: { hint: string }) {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-zinc-950 px-6 text-center text-zinc-500 select-none">
      <PenTool className="h-10 w-10 text-zinc-700" />
      <p className="text-sm">{hint}</p>
    </div>
  )
}
