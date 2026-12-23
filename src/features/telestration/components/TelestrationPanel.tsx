import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, GripVerticalIcon } from 'lucide-react'
import { convertFileSrc } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { toast } from 'sonner'

import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from '@/components/ui/resizable'
import { logger } from '@/lib/logger'
import {
  VideoOverlay,
  type VideoOverlayDimensions,
  type VideoOverlayHandle,
} from '@/features/vfx/components/VideoOverlay'
import { VfxTimeline } from '@/features/vfx/components/VfxTimeline'
import { VideoPlaybackBar } from '@/features/vfx/components/VideoPlaybackBar'
import { VfxVideoProvider } from '@/features/vfx/context/VfxVideoContext'
import { RightPanel } from './RightPanel'
import { ClipsList } from './ClipsList'
import { useDetectionFrames } from '@/features/vfx/hooks/useDetectionFrames'
import {
  PLAYER_MATCH_PROBLEM,
  usePlayerMatch,
} from '@/features/vfx/hooks/usePlayerMatch'
import { useVfxPersistence } from '@/features/vfx/hooks/useVfxPersistence'
import { useStaleTrackBindings } from '@/features/vfx/hooks/useStaleTrackBindings'
import { useVfxToolStore } from '@/shared/stores/vfxToolStore'
import {
  colorWithAlpha,
  makeArrowFromPreview,
  useVfxStore,
} from '@/shared/stores/vfxStore'
import { interpolateArrowAt } from '@/features/vfx/lib/interpolation'
import { arrowMidHandle } from '@/features/vfx/tools/arrowTool'
import { widthToShaftM } from '@/features/vfx/lib/arrowStyle'
import {
  apexYToArcHeightM,
  computeArc3dApex,
} from '@/features/vfx/lib/arc3dGeometry'
import { effectBoundsPx, isMovableEffect } from '@/features/vfx/lib/moveEffect'
import {
  applyEffectToolbarPosition,
  resolveEffectForToolbar,
} from '@/features/vfx/lib/effectToolbarGeometry'
import {
  isChainEffect,
  isDynamicEffect,
  isTrackableEffect,
} from '@/features/vfx/lib/effectClassify'
import { EffectActionToolbar } from '@/features/vfx/components/EffectActionToolbar'
import { drawCalibrationOverlay } from '@/features/vfx/drawers/drawCalibrationOverlay'
import {
  drawCalibrationHandles,
  type CalibrationHandle,
} from '@/features/vfx/drawers/drawCalibrationHandles'
import {
  applyHomography,
  type Mat3,
} from '@/features/tracking-ai/utils/homography'
import {
  lookupReference,
  lookupReferenceByField,
  shortReferenceLabel,
  FIELD_REFERENCES,
} from '@/features/tracking-ai/utils/fieldReferences'
import { drawDetection } from '@/features/vfx/drawers/drawDetection'
import { drawArrow } from '@/features/vfx/drawers/drawArrow'
import { strokeFreeForm } from '@/features/vfx/drawers/drawFreeForm'
import { drawArc3d } from '@/features/vfx/drawers/drawArc3d'
import { drawDefenderPreview } from '@/features/vfx/drawers/drawManMark'
import {
  fieldMToCanvas,
  normToFieldM,
  type Homography,
} from '@/features/vfx/lib/projection'
import type { DrawContext, DrawSourceFrame } from '@/features/vfx/drawers/types'
import {
  anyRevealInProgress,
  MAX_REVEAL_DURATION_MS,
  revealProgress,
} from '@/features/vfx/drawers/reveal'
import {
  hasContinuousPausedDraftAnimation,
  hasContinuousPausedEffectAnimation,
} from '@/features/vfx/lib/pausedAnimation'
import {
  clampEnterToHold,
  enterChannelFor,
  enterRenderState,
  enterWindowMs,
} from '@/features/vfx/lib/enterAnimation'
import { paintEffectLayers } from '@/features/vfx/drawers/effectLayers'
import { toolFor } from '@/features/vfx/tools'
import { drawSelectionOutline } from '@/features/vfx/drawers/drawSelectionOutline'
import {
  measureTextEffectBbox,
  type TextBbox,
} from '@/features/vfx/drawers/drawText'
import { measureTimerEffectBbox } from '@/features/vfx/drawers/drawTimer'
import { strokeZone } from '@/features/vfx/drawers/drawZone'
import {
  drawLinkedRings,
  resolveRingCenters,
} from '@/features/vfx/drawers/drawLinkedRings'
import { TACTICAL_AREA_FILL_ALPHA } from '@/features/vfx/lib/tacticalAreaStyle'
import { shouldShowFinishAuthoringHint } from '@/features/vfx/lib/authoringHint'
import { drawFormationArea } from '@/features/vfx/drawers/drawFormationArea'
import { drawTerrainLine } from '@/features/vfx/drawers/drawTerrainLine'
import { drawMovePlayer } from '@/features/vfx/drawers/drawMovePlayer'
import { placePlayerPlates } from '@/features/vfx/drawers/drawPlayerPlate'
import { drawTrackLockIndicators } from '@/features/vfx/drawers/drawTrackLockIndicator'
import { groundRing, strokeGroundRing } from '@/features/vfx/drawers/groundRing'
import { designSpace } from '@/features/vfx/lib/designSpace'
import { holdExitAlpha } from '@/features/vfx/lib/holdExit'
import { hitTestEffects } from '@/features/vfx/lib/hitTest'
import { hitTestVisionConeControlPoint } from '@/features/vfx/lib/visionConeControlPoints'
import { ADJUSTMENT_HANDLE_HIT_RADIUS_PX } from '@/features/vfx/tools/selectionStyle'
import {
  BURN_IN_QUALITY_SETTINGS,
  burnInDefaultOutputName,
  type BurnInQualityPreset,
} from '@/features/vfx/lib/burnInExport'
import { runBurnInExport } from '@/features/telestration/export/burnInExportController'
import { BurnInSourceFrameController } from '@/features/telestration/export/burnInSourceFrame'
import type {
  EnterSpec,
  HoldSegment,
  MovePlayerEffect,
  Vec2Norm,
  VfxEffect,
} from '@/features/vfx/types'
import {
  holdAtDisplayedFrame,
  holdSourceMsForDisplayedFrame,
  isEffectVisibleInPresentation,
  normalizeHolds,
  playbackToPres,
  presToSource,
  presentationDurationMs,
  sourceToPres,
} from '@/features/vfx/lib/presentationTime'
import { snapMsToFramePts } from '@/features/vfx/lib/frameNav'
import { makePlayerPlate, plateFrom } from '@/features/vfx/lib/playerPlate'
import { resolveSpotlightTrailSegments } from '@/features/vfx/lib/spotlightTrail'
import {
  detectionFeet,
  projectPlayersToField,
  type FieldPosition,
} from '@/features/vfx/lib/fieldPosition'
import {
  anchorEffectToFeet,
  hitTestPlayerAt,
  hitTestVisiblePlayerAt,
  snapPointToVisiblePlayerFeet,
} from '@/features/vfx/lib/trackAnchor'
import { toggleTimerAt } from '@/features/vfx/lib/timerTime'
import { resolvePersistenceRoot } from '../lib/persistenceRoot'
import { findCrossedHold } from '@/features/vfx/lib/holdPlayback'
import {
  holdClockDelayMs,
  retimeHoldClock,
  sampleHoldClock,
  startHoldClock,
  type HoldClock,
} from '@/features/vfx/lib/holdClock'
import {
  createVfxExportModelSnapshot,
  pictureUse,
} from '@/features/vfx/lib/exportSnapshot'
import { registerCloseTask } from '@/features/vfx/lib/closeFlushGuard'
import {
  createMovePlayerDraft,
  primePlayerCutouts,
} from '@/features/vfx/lib/playerCutout'
import { commands } from '@/lib/bindings'
import type { FieldCalibration, CalibrationTrackSample } from '@/lib/bindings'
import {
  ensureTrackingForFollow,
  FOLLOW_TRACKING_MESSAGE,
  useAutoTrackingPipeline,
  maybeAutoStartAiTracking,
} from '../hooks/useAutoTrackingPipeline'
import { useClipDiscovery } from '../hooks/useClipDiscovery'
import { useProxySource } from '../hooks/useProxySource'
import {
  canSwapNow,
  captureResumeState,
  resumeSeekTarget,
} from '../lib/playbackSourceSwap'
import { useFrameIndex } from '@/hooks/useFrameIndex'
import { useTimelineResize } from '../hooks/useTimelineResize'
import { useVideoElementInfo } from '../hooks/useVideoElementInfo'
import type { Clip } from '../types'
import { writeArrowEndpoint, writeArrowMid } from '../lib/arrowGeometry'
import { shouldComputeFrameCalibration } from '../lib/frameCalibrationDemand'
import {
  calibrationFromCornerSeries,
  previewCalibrationFromWorkingPoints,
  MANUAL_POINT_WEIGHT,
} from '../lib/calibrationMath'
import {
  applyChainFollow,
  applyZoneFollow,
  bindChainWhenReady,
  bindZoneWhenReady,
  followTargetUnder,
} from '../lib/followBinding'
import { EditorHeader } from './EditorHeader'
import { EditorEmpty } from './EditorEmpty'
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
 * Standalone Telestration window panel.
 *
 * VFX workflow:
 *   1. Lists all clips under `<projectDir>/clips/` (auto-clips or manual trims).
 *   2. Click a clip thumbnail to enter the edit view with VideoOverlay.
 *   3. Apply VFX, then export with FFmpeg burn-in.
 */

export function TelestrationPanel() {
  const { t } = useTranslation()
  const currentProject = useProjectStore(state => state.currentProject)
  const {
    projectDir,
    activeDir,
    clips,
    loading,
    loadError,
    openCustomDir,
    refresh,
    reorderClips,
  } = useClipDiscovery()
  const [selectedClip, setSelectedClip] = useState<Clip | null>(null)
  const selectedVideoId = selectedClip?.name ?? null
  const [projectId, setProjectId] = useState<string | null>(null)

  // Sync window title with current project and language
  useEffect(() => {
    const baseTitle = t('telestration.title', {
      defaultValue: 'Telestration',
    })
    const title = currentProject
      ? `${baseTitle} — ${currentProject.name}`
      : baseTitle
    getCurrentWindow()
      .setTitle(title)
      .catch(err => {
        logger.warn('Failed to set Telestration window title', { error: err })
      })
  }, [currentProject, t])

  // Bookmarked clips (for batch burn-in export). Independent of selection.
  const [bookmarkedPaths, setBookmarkedPaths] = useState<Set<string>>(
    () => new Set()
  )
  const toggleBookmark = useCallback((path: string) => {
    setBookmarkedPaths(prev => {
      const next = new Set(prev)
      if (next.has(path)) {
        next.delete(path)
      } else {
        next.add(path)
      }
      return next
    })
  }, [])

  const effectiveDir = activeDir ?? projectDir
  const persistenceProjectDir = resolvePersistenceRoot(projectDir, activeDir)

  // Clear the selected clip and bookmarks whenever the folder changes so that
  // a clip from folder A is never left playing when the user switches to B.
  useEffect(() => {
    setSelectedClip(null)
    setBookmarkedPaths(new Set())
  }, [activeDir])

  // Playback proxy (4K smoothness): play a 1080p proxy when built, else the
  // original. `sourceDims` is the clip's true resolution — the space the
  // calibration homography lives in — kept in a ref so the referentially
  // stable `drawFrame` can read it without re-subscribing.
  const {
    playbackPath,
    sourceDims: proxySourceDims,
    sourceDurationMs: proxySourceDurationMs,
    generating: proxyGenerating,
    progress: proxyProgress,
    swapTarget: proxySwapTarget,
  } = useProxySource(persistenceProjectDir, selectedClip?.path ?? null)
  const sourceDimsRef = useRef<{ width: number; height: number } | null>(null)
  /** The selected clip's real path. `commitCalibration` is a `useCallback` that
   *  must not re-create on clip change, so it reads the path from here instead
   *  of closing over it — and a ref, not a rebuilt string: clips can come from
   *  any folder the user browses to (`useClipDiscovery`'s custom directory), so
   *  `<projectDir>/clips/<name>` is simply wrong for those. */
  const selectedClipPathRef = useRef<string | null>(null)
  /** The calibration the last live frame was drawn with, so a click is tested
   *  against the geometry that is on screen (see `currentHitTestContext`). */
  const lastDrawnCalibrationRef = useRef<FieldCalibration | null>(null)
  sourceDimsRef.current = proxySourceDims
  selectedClipPathRef.current = selectedClip?.path ?? null

  // Per-frame PTS index for frame-accurate stepping. Built from the original
  // clip (stable identity; frame timing matches the CFR proxy), background-
  // cached; the playback bar falls back to fps until it lands.
  const frameIndex = useFrameIndex(
    persistenceProjectDir,
    selectedClip?.path ?? null
  )
  // Ref mirror so stable callbacks (hold creation, zone commit) read the
  // latest index without re-subscribing — same pattern as sourceDimsRef.
  const frameIndexRef = useRef(frameIndex)
  frameIndexRef.current = frameIndex

  // Persist user-drawn effects (Arrow / Text / Zone) to the project's
  // SQLite — see useVfxPersistence for load / debounced-save / delete /
  // one-shot-clear semantics.
  useVfxPersistence(persistenceProjectDir, selectedClip?.path ?? null)

  // Re-tracking renumbers every player, so an effect bound before it now names
  // an id the clip no longer has. That hides the effect exactly like an
  // occlusion does; this tells the two apart.
  useStaleTrackBindings(projectId, selectedVideoId)

  const showBoxes = useVfxToolStore(s => s.showBoxes)
  const showFieldLines = useVfxToolStore(s => s.showFieldLines)
  const effects = useVfxStore(s => s.effects)
  const holds = useVfxStore(s => s.holds)
  const selectedTool = useVfxStore(s => s.selectedTool)
  const selectedEffectId = useVfxStore(s => s.selectedEffectId)
  const preview = useVfxStore(s => s.preview)
  const zoneDraft = useVfxStore(s => s.zoneDraft)
  const linkedRingsDraft = useVfxStore(s => s.linkedRingsDraft)
  const manMarkPendingDefenderId = useVfxStore(s => s.manMarkPendingDefenderId)

  const [pendingText, setPendingText] = useState<{
    pos: Vec2Norm
    clientX: number
    clientY: number
  } | null>(null)
  // The "track" action switches to select mode and prompts the analyst to
  // click a player to anchor the selected effect; the hint clears once the
  // selection changes (see below) or the effect becomes anchored.
  const [trackPickHint, setTrackPickHint] = useState(false)
  const [followPreparation, setFollowPreparation] = useState<{
    effectId: string
    phase: 'checking' | 'tracking'
  } | null>(null)
  // Invalidates an async follow-readiness result when confirmation/delete
  // closes the operation before the readiness probe returns.
  const followRequestRef = useRef(0)
  // Cancels an in-flight chain/zone bind retry loop (R1) when a new bind
  // starts or the clip switches / the panel unmounts, so a late `onDone`
  // can't fire setState against an abandoned operation.
  const bindCancelRef = useRef<(() => void) | null>(null)
  const aiTrackingStateRunning = useTrackingStore(s => s.aiTracking.isRunning)
  const aiTrackingStateProjectId = useTrackingStore(s => s.aiTracking.projectId)
  const aiTrackingStateVideoId = useTrackingStore(s => s.aiTracking.videoId)
  const aiTrackingStateProgress = useTrackingStore(s => s.aiTracking.progress)
  const aiTrackingStateCurrentFrame = useTrackingStore(
    s => s.aiTracking.currentFrame
  )
  const aiTrackingStateTotalFrames = useTrackingStore(
    s => s.aiTracking.totalFrames
  )
  const aiTrackingStateError = useTrackingStore(s => s.aiTracking.error)
  const aiTrackingMatchesSelectedClip =
    aiTrackingStateProjectId === projectId &&
    aiTrackingStateVideoId === selectedVideoId
  const aiTrackingRunning =
    aiTrackingMatchesSelectedClip && aiTrackingStateRunning
  const aiTrackingProgress = aiTrackingMatchesSelectedClip
    ? aiTrackingStateProgress
    : 0
  const aiTrackingCurrentFrame = aiTrackingMatchesSelectedClip
    ? aiTrackingStateCurrentFrame
    : 0
  const aiTrackingTotalFrames = aiTrackingMatchesSelectedClip
    ? aiTrackingStateTotalFrames
    : 0
  const aiTrackingError = aiTrackingMatchesSelectedClip
    ? aiTrackingStateError
    : null
  useEffect(() => {
    setTrackPickHint(false)
  }, [selectedEffectId])
  useEffect(() => {
    if (!followPreparation || followPreparation.phase !== 'tracking') return
    if (aiTrackingRunning) return
    if (aiTrackingError) {
      toast.error(t('telestration.vfx.trackFailed'), {
        description: aiTrackingError,
      })
      setFollowPreparation(null)
      return
    }
    if (aiTrackingProgress < 100) return

    const store = useVfxStore.getState()
    const effect = store.effects.find(
      item => item.id === followPreparation.effectId
    )
    if (effect?.kind === 'zone') {
      store.setTool('select')
      store.selectEffect(effect.id)
      bindCancelRef.current?.()
      bindCancelRef.current = bindZoneWhenReady(
        effect.id,
        () =>
          drawStateRef.current.getFrameAt(
            overlayHandleRef.current?.video?.currentTime ?? 0
          )?.detections,
        currentSourceMs(),
        bound => {
          if (bound) void overlayHandleRef.current?.video?.play()
          else toast.info(t('telestration.vfx.chainNeedsPlayers'))
          overlayHandleRef.current?.tickOnce()
        }
      )
    } else if (effect && isChainEffect(effect)) {
      store.setTool('select')
      store.selectEffect(effect.id)
      bindCancelRef.current?.()
      bindCancelRef.current = bindChainWhenReady(
        effect.id,
        () =>
          drawStateRef.current.getFrameAt(
            overlayHandleRef.current?.video?.currentTime ?? 0
          )?.detections,
        currentSourceMs(),
        bound => {
          if (bound) void overlayHandleRef.current?.video?.play()
          else toast.info(t('telestration.vfx.chainNeedsPlayers'))
          overlayHandleRef.current?.tickOnce()
        }
      )
    } else if (effect && isTrackableEffect(effect)) {
      store.setTool('select')
      store.selectEffect(effect.id)
      // Auto-bind to the player already under the mark and start playback so
      // the follow is visible immediately; fall back to a manual pick when the
      // mark isn't over a detected player.
      const detections = drawStateRef.current.getFrameAt(
        overlayHandleRef.current?.video?.currentTime ?? 0
      )?.detections
      const boundId = followTargetUnder(effect, detections)
      if (boundId != null) {
        store.bindEffectToTrack(effect.id, boundId, currentSourceMs())
        void overlayHandleRef.current?.video?.play()
      } else {
        setTrackPickHint(true)
      }
    }
    setFollowPreparation(null)
  }, [
    followPreparation,
    aiTrackingRunning,
    aiTrackingProgress,
    aiTrackingError,
    t,
  ])
  const [isExportingBurnIn, setIsExportingBurnIn] = useState(false)
  const [burnInProgress, setBurnInProgress] = useState(0)
  const [burnInQuality, setBurnInQuality] =
    useState<BurnInQualityPreset>('balanced')
  const exportIdRef = useRef<string | null>(null)
  const exportAbortRef = useRef<AbortController | null>(null)
  const exportSettledRef = useRef<Promise<void> | null>(null)
  const exportProgressRef = useRef({ render: 0, native: 0 })
  const arrowDragRef = useRef<Vec2Norm | null>(null)
  const freeFormDraftRef = useRef<Vec2Norm[] | null>(null)
  const movePlayerDraftRef = useRef<MovePlayerEffect | null>(null)

  useEffect(() => {
    if (selectedTool !== 'freeForm') freeFormDraftRef.current = null
    if (selectedTool !== 'movePlayer' && movePlayerDraftRef.current) {
      movePlayerDraftRef.current = null
      overlayHandleRef.current?.tickOnce()
    }
  }, [selectedTool])

  // Persisted cutouts decode asynchronously after reopening a clip. Prime them
  // outside the synchronous drawer, then force one paused redraw when ready.
  useEffect(() => {
    const cutouts = effects.filter(
      (effect): effect is MovePlayerEffect => effect.kind === 'movePlayer'
    )
    if (cutouts.length === 0) return
    let cancelled = false
    void primePlayerCutouts(cutouts)
      .then(() => {
        if (!cancelled) overlayHandleRef.current?.tickOnce()
      })
      .catch(() => {
        // Schema validation protects the payload shape; a corrupt PNG simply
        // leaves this one cutout hidden instead of producing an unhandled task.
      })
    return () => {
      cancelled = true
    }
  }, [effects])

  // Populated during drawFrame so the 'select' tool's pointerdown can do an
  // accurate text bbox hit-test without measuring the canvas twice per frame.
  const textBboxRef = useRef<Map<string, TextBbox>>(new Map())
  const effectToolbarRef = useRef<HTMLDivElement | null>(null)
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

  // The clip's TRUE source resolution — the space the calibration homography
  // and every detection bbox live in (`commands::proxy::ProxyStatus.source*`,
  // `inference::video::resolve_decode_source`). `videoSize` is the <video>
  // ELEMENT's size, which is the proxy's ~1080p whenever a 4K clip plays its
  // proxy; using it as the source size scaled detections, the pitch overlay and
  // the points written back into the calibration table by source/proxy.
  // `videoSize` stays the right answer for element-level questions only.
  const sourceVideoSize = proxySourceDims ?? videoSize

  const { prepareFrameAt, getFrameAt, getTrackAnchorAt, getTrackTrailAt } =
    useDetectionFrames(selectedClip?.path, {
      sourceVideoSize,
      projectId,
      videoId: selectedVideoId,
    })
  const { preparePlayerMatchAt, getPlayerMatchAt } = usePlayerMatch({
    projectId,
    clip: selectedClip,
    durationMs: proxySourceDurationMs,
    fps: frameIndex?.fps ?? null,
    source: sourceVideoSize,
  })
  // Reads the match data while the pointer is still on its way to a player.
  useEffect(() => {
    if (selectedTool !== 'playerPlate') return
    void preparePlayerMatchAt(overlayHandleRef.current?.video?.currentTime ?? 0)
  }, [selectedTool, preparePlayerMatchAt])

  // True while a follow is being set up (tracking prepared / picking a
  // player): suppress the selected effect's dashed outline so the confirm
  // phase doesn't ring the mark in white dashes.
  const followConfirmActive = followPreparation != null || trackPickHint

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
    holds,
    preview,
    zoneDraft,
    linkedRingsDraft,
    selectedTool,
    selectedEffectId,
    followConfirmActive,
    showBoxes,
    showFieldLines,
    sourceVideoSize,
    getFrameAt,
    getTrackAnchorAt,
    getTrackTrailAt,
    getPlayerMatchAt,
  })
  useEffect(() => {
    drawStateRef.current = {
      effects,
      holds,
      preview,
      zoneDraft,
      linkedRingsDraft,
      selectedTool,
      selectedEffectId,
      followConfirmActive,
      showBoxes,
      showFieldLines,
      sourceVideoSize,
      getFrameAt,
      getTrackAnchorAt,
      getTrackTrailAt,
      getPlayerMatchAt,
    }
    overlayHandleRef.current?.tickOnce()
  }, [
    effects,
    holds,
    preview,
    zoneDraft,
    linkedRingsDraft,
    selectedTool,
    selectedEffectId,
    followConfirmActive,
    showBoxes,
    showFieldLines,
    sourceVideoSize,
    getFrameAt,
    getTrackAnchorAt,
    getTrackTrailAt,
    getPlayerMatchAt,
  ])

  // Editable control-point drag state for Arrow, Terrain Line and Vision Cone.
  const endpointDragRef = useRef<{
    effectId: string
    which: 'start' | 'end' | 'mid' | 'apex' | 'left' | 'right'
  } | null>(null)
  // Lob height-handle drag state (drags the arc peak to change arcHeightM).
  const arcHeightDragRef = useRef<{ effectId: string } | null>(null)
  // Whole-effect move drag (grab inside the selection box and drag it around).
  const moveDragRef = useRef<{ effectId: string; last: Vec2Norm } | null>(null)
  useEffect(() => {
    return () => {
      endpointDragRef.current = null
      arcHeightDragRef.current = null
      moveDragRef.current = null
      useVfxStore.getState().cancelGesture()
    }
  }, [selectedClip?.path])
  // Progressive draw-in ("逐步绘制"): per-effect wall-clock start time (ms) for
  // the grow animation, plus the set of effect ids drawn last frame. An effect
  // (re)starts its reveal when it flips hidden→visible — during playback as the
  // playhead crosses its window, and when a blue-dot seek lands on its frame.
  const revealStartRef = useRef<Map<string, number>>(new Map())
  const prevRevealVisibleRef = useRef<Set<string>>(new Set())
  // Effects actually painted on the frame currently on screen. The select tool
  // hit-tests against this, not the whole clip's effects: a static drawing whose
  // frame (or freeze hold) has passed is invisible here, so clicking or hovering
  // its old screen area must find nothing.
  const visibleEffectIdsRef = useRef<ReadonlySet<string>>(new Set())
  // Id of the selected effect when the current frame does NOT paint it — the
  // action bar hides rather than floating over empty grass. Kept as state (the
  // bar renders in React) but written only on the frames where the answer
  // flips, so scrubbing doesn't re-render per frame. null = "on screen, or not
  // yet known", so a freshly drawn effect gets its bar immediately.
  const [hiddenSelectionId, setHiddenSelectionId] = useState<string | null>(
    null
  )
  const hiddenSelectionRef = useRef<string | null>(null)
  // Reveal clocks reset on clip switch so effects grow in when a new clip's
  // drawings first appear.
  useEffect(() => {
    revealStartRef.current.clear()
    prevRevealVisibleRef.current.clear()
  }, [selectedClip?.path])

  // Abandon any pending chain/zone bind retry when the clip switches or the
  // panel unmounts (R1) — a late onDone must not setState on a stale operation.
  useEffect(() => {
    return () => bindCancelRef.current?.()
  }, [selectedClip?.path])

  // Invisible auto-tracking pipeline — full state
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
  // Whole-clip dense corner track (see the fetch effect below) — cached so the
  // overlay interpolates the pitch pose locally per displayed frame.
  const trackSeriesRef = useRef<CalibrationTrackSample[] | null>(null)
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
        if (res.status === 'error') {
          logger.warn('[calibration] interpolation failed', {
            error: res.error,
          })
          return
        }
        if (res.data) interpCalibRef.current = res.data
      })
      .catch(error =>
        logger.warn('[calibration] interpolation IPC failed', { error })
      )
      .finally(() => {
        calibSyncRef.current.inFlight = false
      })
  }, [])

  // Stored calibration changed (`calibrationEpoch`: a finished field-tracking
  // pass, or a keyframe saved/deleted). Invalidate the throttled calibration
  // cache + force one redraw so the change shows immediately, even while the
  // video is paused (lastMs gate would skip it).
  const calibrationEpoch = useCalibrationStore(s => s.calibrationEpoch)
  useEffect(() => {
    if (calibrationEpoch === 0) return
    calibSyncRef.current.lastMs = -1
    const video = overlayHandleRef.current?.video
    const ms = Math.max(0, Math.round((video?.currentTime ?? 0) * 1000))
    syncInterpolatedCalibration(ms)
    overlayHandleRef.current?.tickOnce()
  }, [calibrationEpoch, syncInterpolatedCalibration])

  // Clip switch: drop the previous clip's interpolated overlay cache + throttle
  // gate so its field lines don't ghost onto the new video before the new
  // calibration loads (calibrationRef is cleared by the auto-tracking pipeline;
  // this clears the interpolated companion). Redraw once so the stale overlay
  // disappears immediately even while paused.
  useEffect(() => {
    interpCalibRef.current = null
    trackSeriesRef.current = null
    calibSyncRef.current = { lastFetchAt: 0, lastMs: -1, inFlight: false }
    overlayHandleRef.current?.tickOnce()
  }, [selectedVideoId])

  // Whole-clip dense corner track, fetched once and cached so the overlay can
  // interpolate the pitch pose LOCALLY every displayed frame (no per-frame IPC,
  // no 150ms throttle — that's what made the lines lag-then-snap during a pan).
  // Manual-only clips return their sparse keyframes through the same series,
  // so preview and export share local interpolation. Refetched on clip switch
  // and whenever stored calibration changes (`calibrationEpoch`: a finished
  // per-frame pass, a saved or deleted keyframe) so the series never lags the
  // database.
  useEffect(() => {
    let cancelled = false
    trackSeriesRef.current = null
    const project = useProjectStore.getState().currentProject
    const vid = useCalibrationStore.getState().videoId
    if (!project || !vid) return
    commands
      .calibrationTrackSeries(project.id, vid)
      .then(res => {
        if (cancelled) return
        if (res.status === 'error') {
          logger.warn('[calibration] track series failed', { error: res.error })
          return
        }
        trackSeriesRef.current = res.data.length > 0 ? res.data : null
        overlayHandleRef.current?.tickOnce()
      })
      .catch(error =>
        logger.warn('[calibration] track series IPC failed', { error })
      )
    return () => {
      cancelled = true
    }
  }, [selectedVideoId, calibrationEpoch, projectId])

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
  const calibEditing = showFieldLines && videoPaused && !!sourceVideoSize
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

  // Switching tools: clear any inline cursor left behind (the select tool sets
  // 'move'/'pointer' inline on hover, which would otherwise override the next
  // tool's resting cursor class).
  useEffect(() => {
    const canvas = overlayHandleRef.current?.canvas
    if (canvas) canvas.style.cursor = ''
  }, [selectedTool])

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
    if (exact.status === 'error') {
      throw new Error(exact.error.message)
    }
    let calib: FieldCalibration | null = exact.data
    if (!calib) {
      const interp = await commands.calibrationAtTime(project.id, vid, timeMs)
      if (interp.status === 'error') {
        throw new Error(interp.error.message)
      }
      calib = interp.data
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
        // Source pixels, so the bounds are the SOURCE frame's — the element is
        // showing a 1080p proxy on a 4K clip, and measuring against that
        // discarded every saved point in the right/bottom half of the frame.
        const fw = sourceDimsRef.current?.width ?? 0
        const fh = sourceDimsRef.current?.height ?? 0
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
        const w = sourceDimsRef.current?.width ?? 0
        const h = sourceDimsRef.current?.height ?? 0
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
      ).catch(error =>
        logger.warn('[calibration] failed to seed working points', { error })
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
      // …and tell every other cache of stored calibration (track series,
      // RightPanel's keyframe list) that a keyframe was written.
      useCalibrationStore.getState().bumpCalibrationEpoch()
      // Recompute the clip's overall confidence (hand-corrected frames count as
      // 100%) so the status pill shows the live number instead of a bare ✓ —
      // every handle drag commits, so the pill updates in real time.
      const overallRes = await commands.calibrationOverallConfidence(
        project.id,
        vid
      )
      const overall =
        overallRes.status === 'ok'
          ? (overallRes.data ?? useCalibrationStore.getState().confidence)
          : useCalibrationStore.getState().confidence
      if (overallRes.status === 'error') {
        logger.warn('[calibration] overall confidence failed', {
          error: overallRes.error,
        })
      }
      useCalibrationStore
        .getState()
        .setResolved(saved.data, 'manual', 'manual', overall)
      // A manual correction may have pushed the overall confidence over the
      // bar → re-evaluate and auto-start AI tracking if so (decoupled from
      // clip entry; only fires once and never if already tracked).
      const clipPath = selectedClipPathRef.current
      if (!clipPath) return
      void maybeAutoStartAiTracking({
        projectId: project.id,
        videoId: vid,
        videoPath: clipPath,
      }).catch(error =>
        logger.warn('[calibration] AI tracking start failed', { error })
      )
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
        await tracking.loadTrackingData()
        if (cancelled) return
      }
      setProjectId(project.id)
    })()
    return () => {
      cancelled = true
    }
  }, [projectDir])

  const onManualCalibrationSaved = autoTracking.resumeWithCalibration

  // Rendering and native encoding now overlap through image2pipe. Combine both
  // monotonic clocks instead of treating them as sequential phases.
  useEffect(() => {
    let cancelled = false
    const unlisten = listen<BurnInProgressEvent>(
      'burn-in-export-progress',
      event => {
        if (event.payload.exportId !== exportIdRef.current) return
        exportProgressRef.current.native = event.payload.progress
        const { render, native } = exportProgressRef.current
        setBurnInProgress(render * 0.4 + native * 0.6)
      }
    )
    return () => {
      cancelled = true
      unlisten.then(dispose => {
        if (cancelled) dispose()
      })
    }
  }, [])

  useEffect(() => {
    const cancelActiveExport = async () => {
      exportAbortRef.current?.abort()
      const exportId = exportIdRef.current
      if (exportId) {
        // Await the native acknowledgement before the webview is destroyed;
        // otherwise FFmpeg can outlive a Telestration-only window close.
        try {
          const result = await commands.cancelBurnInExport(exportId)
          if (result.status === 'error') {
            logger.warn('Failed to cancel burn-in export during close', {
              error: result.error,
            })
          }
        } catch (error) {
          logger.warn('Burn-in cancellation IPC failed during close', { error })
        }
      }
      await exportSettledRef.current
    }
    const unregister = registerCloseTask(cancelActiveExport)
    return () => {
      unregister()
      // Normal route/panel unmount is not a window close, so it does not pass
      // through the close-task registry and still needs explicit teardown.
      exportAbortRef.current?.abort()
      const exportId = exportIdRef.current
      if (exportId) void commands.cancelBurnInExport(exportId)
    }
  }, [])

  // ─── Freeze-frame hold playback ─────────────────────────────────────────
  // Small state machine: playing → holding(segment) → playing. Lives in refs
  // (no React state) because it's driven from the rVFC draw loop; inline in
  // the panel per the React-Compiler constraint on canvas-ref hooks.
  const holdPlaybackRef = useRef<{
    holdId: string
    sourceMs: number
    generation: number
    clock: HoldClock
    timeout: ReturnType<typeof setTimeout> | null
  } | null>(null)
  const holdGenerationRef = useRef(0)
  /** Proxy sources this element has already been handed, so a swap runs once. */
  const swappedSourceRef = useRef<string | null>(null)
  const isExportingBurnInRef = useRef(isExportingBurnIn)
  isExportingBurnInRef.current = isExportingBurnIn
  const proxySwapAttemptRef = useRef<(() => void) | null>(null)

  // Last draw-loop source ms; -1 = "reset" (after a seek / clip switch) so a
  // jump is never mistaken for playback crossing a hold.
  const lastDrawMsRef = useRef(-1)
  // Set around our own hold-enter seek so the 'seeking' listener doesn't
  // read it as a user scrub and cancel the hold it just started.
  const internalSeekRef = useRef(false)
  // Armed for exactly the first presented frame after a user starts playback
  // from the beginning. The normal strict crossing test cannot see a 0 ms hold.
  const includeStartHoldRef = useRef(false)
  const resumingFromHoldRef = useRef(false)

  const cancelHoldPlayback = useCallback(() => {
    const active = holdPlaybackRef.current
    if (!active) return
    if (active.timeout) clearTimeout(active.timeout)
    holdGenerationRef.current += 1
    holdPlaybackRef.current = null
    overlayHandleRef.current?.tickOnce()
  }, [])

  const completeHoldPlayback = useCallback(
    (holdId: string, generation: number) => {
      const active = holdPlaybackRef.current
      if (
        !active ||
        active.holdId !== holdId ||
        active.generation !== generation
      ) {
        return
      }
      if (active.timeout) clearTimeout(active.timeout)
      holdPlaybackRef.current = null
      lastDrawMsRef.current = active.sourceMs
      const video = overlayHandleRef.current?.video
      if (!video) return
      resumingFromHoldRef.current = true
      video.play().catch(() => {
        resumingFromHoldRef.current = false
        /* focus/autoplay rejection — the user can resume manually */
      })
      overlayHandleRef.current?.tickOnce()
    },
    []
  )

  const scheduleHoldCompletion = useCallback(
    (active: NonNullable<typeof holdPlaybackRef.current>) => {
      if (active.timeout) clearTimeout(active.timeout)
      const delayMs = holdClockDelayMs(active.clock)
      if (delayMs <= 0) {
        completeHoldPlayback(active.holdId, active.generation)
        return
      }
      active.timeout = setTimeout(
        () => completeHoldPlayback(active.holdId, active.generation),
        delayMs
      )
    },
    [completeHoldPlayback]
  )

  /** Called once per drawn frame with the source ms: detects contiguous
   *  playback crossing a hold's frame and freezes there. */
  const holdTick = useCallback(
    (timeMs: number) => {
      const lastMs = lastDrawMsRef.current
      lastDrawMsRef.current = timeMs
      const includeStart = includeStartHoldRef.current
      includeStartHoldRef.current = false
      const video = overlayHandleRef.current?.video
      if (!video || video.paused || video.ended) return
      if (holdPlaybackRef.current) return
      const holds = useVfxStore.getState().holds
      const crossed = findCrossedHold(holds, lastMs, timeMs, includeStart)
      if (crossed) {
        const h = crossed
        video.pause()
        // Land exactly on the hold's frame (playback overshot by ≤1 frame).
        internalSeekRef.current = true
        video.currentTime = h.sourceMs / 1000
        const generation = ++holdGenerationRef.current
        const active = {
          holdId: h.id,
          sourceMs: h.sourceMs,
          generation,
          clock: startHoldClock(
            h.holdDurationMs,
            video.playbackRate,
            performance.now()
          ),
          timeout: null,
        }
        holdPlaybackRef.current = active
        scheduleHoldCompletion(active)
        overlayHandleRef.current?.tickOnce()
        return
      }
    },
    [scheduleHoldCompletion]
  )

  // User scrubs/seeks abandon an in-progress hold; our own hold-enter seek
  // (flagged) only resets the crossing detector. A user-initiated play
  // (playback bar, native controls) also skips the rest of the hold.
  useEffect(() => {
    if (!videoEl) return
    const onSeeking = () => {
      lastDrawMsRef.current = -1
      if (internalSeekRef.current) {
        internalSeekRef.current = false
        return
      }
      cancelHoldPlayback()
    }
    const onPlay = () => {
      const wasHolding = holdPlaybackRef.current != null
      const resumingFromHold = resumingFromHoldRef.current
      resumingFromHoldRef.current = false
      cancelHoldPlayback()
      includeStartHoldRef.current =
        !wasHolding && !resumingFromHold && videoEl.currentTime <= 0.05
    }
    const onRateChange = () => {
      const active = holdPlaybackRef.current
      if (!active) return
      active.clock = retimeHoldClock(
        active.clock,
        videoEl.playbackRate,
        performance.now()
      )
      scheduleHoldCompletion(active)
      overlayHandleRef.current?.tickOnce()
    }
    videoEl.addEventListener('seeking', onSeeking)
    videoEl.addEventListener('play', onPlay)
    videoEl.addEventListener('ratechange', onRateChange)
    return () => {
      videoEl.removeEventListener('seeking', onSeeking)
      videoEl.removeEventListener('play', onPlay)
      videoEl.removeEventListener('ratechange', onRateChange)
    }
  }, [videoEl, cancelHoldPlayback, scheduleHoldCompletion])

  // Clip switch / unmount: drop any pending resume timer.
  useEffect(() => {
    lastDrawMsRef.current = -1
    includeStartHoldRef.current = false
    resumingFromHoldRef.current = false
    swappedSourceRef.current = null
    return cancelHoldPlayback
  }, [selectedClip?.path, cancelHoldPlayback])

  // A proxy that finished encoding mid-session takes over the element at the
  // next quiet moment, keeping the analyst's position (see
  // `lib/playbackSourceSwap.ts` for why this is imperative rather than a `src`
  // prop change). Held off during a burn-in export and while a freeze hold is
  // playing — the element is paused then, so `canSwapNow` alone would let a
  // reload interrupt the hold.
  useEffect(() => {
    if (!videoEl || !proxySwapTarget) return
    if (swappedSourceRef.current === proxySwapTarget) return
    let disposed = false
    let pendingReady: (() => void) | null = null

    const detachReady = () => {
      if (!pendingReady) return
      videoEl.removeEventListener('loadedmetadata', pendingReady)
      pendingReady = null
    }

    const attempt = () => {
      if (disposed || isExportingBurnInRef.current) return
      if (holdPlaybackRef.current !== null) return
      if (!canSwapNow(videoEl)) return
      if (swappedSourceRef.current === proxySwapTarget) return
      swappedSourceRef.current = proxySwapTarget

      const resume = captureResumeState(videoEl)
      const targetSrc = convertFileSrc(proxySwapTarget)
      const onReady = () => {
        pendingReady = null
        // The same media element survives clip changes. Ignore metadata from
        // this handover if its effect was disposed or another source has
        // already taken ownership of the element.
        if (disposed || videoEl.src !== targetSrc) return
        videoEl.currentTime = resumeSeekTarget(resume, videoEl.duration)
        videoEl.playbackRate = resume.rate
        if (resume.playing) void videoEl.play().catch(() => undefined)
      }
      pendingReady = onReady
      videoEl.addEventListener('loadedmetadata', onReady, { once: true })
      videoEl.src = targetSrc
      videoEl.load()
      logger.info('[proxy] swapped playback source', { atSec: resume.timeSec })
      detach()
    }

    proxySwapAttemptRef.current = attempt
    // No polling: these are exactly the moments `canSwapNow` can flip to true.
    const events = ['pause', 'seeked', 'loadedmetadata'] as const
    const detach = () => {
      for (const type of events) videoEl.removeEventListener(type, attempt)
    }
    for (const type of events) videoEl.addEventListener(type, attempt)
    attempt()

    return () => {
      disposed = true
      detach()
      detachReady()
      if (proxySwapAttemptRef.current === attempt) {
        proxySwapAttemptRef.current = null
      }
    }
  }, [videoEl, proxySwapTarget])

  // Finishing an export is another quiet moment. Retry a swap that became
  // ready while export owned the media pipeline without tearing down a
  // handover that was already waiting for metadata.
  useEffect(() => {
    if (!isExportingBurnIn) proxySwapAttemptRef.current?.()
  }, [isExportingBurnIn])

  /** The paused frame's source ms (snapped to its frame PTS) when the video
   *  is paused — the hold anchor for draw-while-paused commits. Undefined
   *  while playing, so those commits stay whole-clip effects. */
  const holdAtMsIfPaused = useCallback((): number | undefined => {
    const video = overlayHandleRef.current?.video
    if (!video || !video.paused) return undefined
    const sourceMs = Math.max(0, video.currentTime * 1000)
    const index = frameIndexRef.current
    // An early drawing can pre-date the asynchronous exact PTS index. Reuse a
    // hold that resolves to the same displayed frame before returning the
    // canonical PTS, so the index landing never splits one frame into two holds.
    return holdSourceMsForDisplayedFrame(
      useVfxStore.getState().holds,
      index,
      sourceMs
    )
  }, [])

  /** Source ms of the frame on screen right now, paused or playing — the frame
   *  a follow binds on, so it tracks forward from here and not from 0. */
  const currentSourceMs = (): number | undefined => {
    const video = overlayHandleRef.current?.video
    if (!video) return undefined
    return snapMsToFramePts(
      frameIndexRef.current,
      Math.max(0, video.currentTime * 1000)
    )
  }

  // Everything that decides where an effect is drawn on the current frame —
  // the hit-test resolves effects through it, so a click lands on what is on
  // screen: followed players, projected grass-locked shapes.
  const currentHitTestContext = () => {
    const video = overlayHandleRef.current?.video ?? null
    const timeSec = video?.currentTime ?? 0
    return {
      detections: drawStateRef.current.getFrameAt(timeSec)?.detections ?? [],
      trackAnchorAt: (trackId: number) =>
        drawStateRef.current.getTrackAnchorAt(timeSec, trackId),
      calibration: lastDrawnCalibrationRef.current,
      source: sourceDimsRef.current,
      video,
      currentMs: timeSec * 1000,
    }
  }

  const drawFrame = useCallback(
    (
      ctx: CanvasRenderingContext2D,
      timeSec: number,
      canvasDims: VideoOverlayDimensions,
      /** Export-only: explicit presentation context (active hold), computed
       *  by the burn-in wrapper from presToSource. Absent in live playback,
       *  where the hold machine + paused-frame match derive it. */
      presCtx?: {
        activeHoldId: string | null
        animationMs: number
        sourceFrame?: DrawSourceFrame | null
        effects: readonly VfxEffect[]
        holds: readonly HoldSegment[]
        showBoxes: boolean
        showFieldLines: boolean
        calibrationSeries: readonly CalibrationTrackSample[]
        fallbackCalibration: FieldCalibration | null
        sourceVideoSize: { width: number; height: number }
      }
    ) => {
      // Snapshot the entire dynamic draw state for this frame.  Reading
      // from the ref (not closures) is what lets this callback be stable
      // — see the comment block at `drawStateRef` for the why.
      const liveDrawState = drawStateRef.current
      const frameDrawState = presCtx
        ? {
            ...liveDrawState,
            effects: presCtx.effects,
            holds: presCtx.holds,
            preview: null,
            zoneDraft: null,
            linkedRingsDraft: null,
            selectedTool: 'none' as const,
            selectedEffectId: null,
            followConfirmActive: false,
            showBoxes: presCtx.showBoxes,
            showFieldLines: presCtx.showFieldLines,
            sourceVideoSize: presCtx.sourceVideoSize,
          }
        : liveDrawState
      const {
        effects,
        holds,
        preview,
        zoneDraft,
        linkedRingsDraft,
        selectedTool,
        selectedEffectId,
        followConfirmActive,
        showBoxes,
        showFieldLines,
        sourceVideoSize,
        getFrameAt,
        getTrackAnchorAt,
        getTrackTrailAt,
        getPlayerMatchAt,
      } = frameDrawState
      // Live playback drives the hold state machine from here (one call per
      // displayed frame); export rendering supplies presCtx and must not.
      if (!presCtx) holdTick(timeSec * 1000)
      const frame = getFrameAt(timeSec)

      // Per-frame calibration, shared by the pitch overlay, the auto-distance
      // measurement, and every field-space effect (carpet arrow, distance label).
      // The smoothed dense track is interpolated LOCALLY at this exact frame
      // (no IPC / no throttle); manual-only clips fall back to the throttled
      // `calibrationAtTime` cache. Computing it ONCE here keeps all consumers on
      // the same moving-camera pose — otherwise the lines track the camera but
      // the distances / effects drift against a stale calibration.
      const needsCalibration = shouldComputeFrameCalibration({
        showFieldLines,
        effectCount: effects.length,
        selectedTool,
        previewKind: preview?.kind,
        zoneTrackIds: zoneDraft?.trackIds,
        linkedRingNodeCount: linkedRingsDraft?.nodes.length,
      })
      let frameCalib: FieldCalibration | null = null
      if (needsCalibration) {
        const calibTimeMs = Math.max(0, timeSec * 1000)
        const calibrationSeries =
          presCtx?.calibrationSeries ?? trackSeriesRef.current ?? []
        frameCalib = calibrationFromCornerSeries(calibrationSeries, calibTimeMs)
        if (!frameCalib) {
          if (presCtx) {
            frameCalib = presCtx.fallbackCalibration
          } else {
            syncInterpolatedCalibration(Math.round(calibTimeMs))
            frameCalib = interpCalibRef.current ?? calibrationRef.current
          }
        }
      }
      if (!presCtx) lastDrawnCalibrationRef.current = frameCalib

      // Everything that also appears in an export is drawn in the shared
      // design space, so both show the same picture (`lib/designSpace.ts`).
      const { scale, dims } = designSpace(canvasDims)
      ctx.save()
      ctx.scale(scale, scale)
      // Editor controls are drawn in canvas pixels instead: a handle keeps its
      // size on screen however small the video is.
      const inCanvasPixels = (paint: () => void) => {
        ctx.save()
        ctx.scale(1 / scale, 1 / scale)
        paint()
        ctx.restore()
      }

      // Calibration overlay sits BENEATH the player visualizations so
      // halos/boxes paint on top of the pitch lines — same visual stack
      // a broadcast graphics package would use. Routed through
      // drawStateRef.sourceVideoSize because reading videoEl directly
      // here would freeze the closure on the initial-render `null`.
      if (showFieldLines && sourceVideoSize) {
        const calibState = useCalibrationStore.getState()
        if (!presCtx && calibState.editing) {
          // Inline editor: overlay follows the (unsaved) working points live,
          // and the reference points render as draggable handles on top.
          const entries = Object.values(calibState.workingPoints)
          const preview = previewCalibrationFromWorkingPoints(entries)
          // In a fresh-manual session the auto mapping is intentionally hidden
          // until the user's own points (≥4) define a homography — don't fall
          // back to the interpolated / auto calibration.
          const calib =
            preview ?? (calibState.manualFromScratch ? null : frameCalib)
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
          inCanvasPixels(() =>
            drawCalibrationHandles(
              ctx,
              handles,
              calibState.armedRefId,
              sourceVideoSize,
              canvasDims,
              hoveredId
            )
          )
        } else {
          if (frameCalib)
            drawCalibrationOverlay(ctx, frameCalib, sourceVideoSize, dims)
        }
      }

      // Debug detection boxes paint on top of the pitch lines (labels stay
      // readable). Per-player highlights are now user effects (Halo / Spotlight)
      // drawn in the effects pass below.
      if (frame && showBoxes) {
        for (const det of frame.detections) drawDetection(ctx, det, dims)
      }

      // Build a single DrawContext per frame — every effect drawer
      // reads the same view of (video, calibration, currentMs, dims).
      const currentMs = timeSec * 1000
      const drawVideo = overlayHandleRef.current?.video ?? null
      const playingHold = holdPlaybackRef.current
      const liveAnimationMs = playingHold
        ? sourceToPres(playingHold.sourceMs, holds) +
          sampleHoldClock(playingHold.clock, performance.now()).elapsedMs
        : drawVideo?.paused
          ? performance.now()
          : // Presentation time, same as the hold branch above and as
            // `presentationNowMs` below — NOT raw source time. Source time made
            // this clock jump BACKWARDS the moment a hold finished, by the
            // total inserted duration up to that point, so every looping effect
            // (Shine, Man Marking's sweep, radar-orbit) visibly re-phased on
            // leaving a freeze, and the preview's phase never matched the
            // export's monotonic `presSec * 1000`.
            playbackToPres(currentMs, holds, frameIndexRef.current)
      // Presentation-time "now" for entrance schedules (D3a). Export, a
      // playing hold and ordinary playback all resolve to a real presentation
      // timestamp, so one subtraction against the effect's appearance time
      // gives identical progress in preview and in the exported file — and the
      // hold clock's `playbackRate` scaling is respected, which raw wall time
      // would ignore. `null` while paused for authoring: presentation time is
      // frozen there, so the entrance falls back to the live visibility clock.
      const presentationNowMs = presCtx
        ? presCtx.animationMs
        : playingHold || drawVideo?.paused === false
          ? liveAnimationMs
          : null
      const dctx: DrawContext = {
        dims,
        currentMs,
        animationMs: presCtx?.animationMs ?? liveAnimationMs,
        video: drawVideo,
        sourceFrame: presCtx
          ? (presCtx.sourceFrame ?? null)
          : drawVideo
            ? {
                id: overlayHandleRef.current?.presentedFrames ?? 0,
                image: drawVideo,
                width: drawVideo.videoWidth,
                height: drawVideo.videoHeight,
              }
            : null,
        source: presCtx?.sourceVideoSize ?? sourceDimsRef.current,
        calibration: frameCalib,
        detections: frame?.detections ?? [],
        // Multi-anchor effects (linked rings / formation area) resolve one
        // position per node, so they need the interpolated resolver rather than
        // the last sampled frame's raw detections — see `resolveRingCenters`.
        trackAnchorAt: (trackId: number) => getTrackAnchorAt(timeSec, trackId),
        trackTrailAt: (trackId: number, durationMs: number) =>
          resolveSpotlightTrailSegments({
            samples: getTrackTrailAt(timeSec, trackId, durationMs),
            currentMs,
            durationMs,
            dims,
            source: presCtx?.sourceVideoSize ?? sourceDimsRef.current,
            currentCalibration: frameCalib,
            calibrationAt: sampleMs =>
              calibrationFromCornerSeries(
                presCtx?.calibrationSeries ?? trackSeriesRef.current ?? [],
                sampleMs
              ),
          }),
      }

      // Presentation context for effect visibility: export passes it in;
      // live playback derives it — an in-progress hold, or (while paused on
      // a hold's frame) that hold, so freshly drawn hold effects stay
      // visible for editing.
      const activeHoldId = presCtx
        ? presCtx.activeHoldId
        : (holdPlaybackRef.current?.holdId ??
          (overlayHandleRef.current?.video?.paused
            ? (holdAtDisplayedFrame(holds, frameIndexRef.current, currentMs)
                ?.id ?? null)
            : null))

      const plates = effects.flatMap(effect =>
        effect.kind === 'playerPlate' &&
        isEffectVisibleInPresentation(effect, currentMs, activeHoldId)
          ? [effect]
          : []
      )
      const playerMatch = plates.length > 0 ? getPlayerMatchAt(timeSec) : null
      if (playerMatch) {
        dctx.plates = placePlayerPlates(
          ctx,
          plates,
          playerMatch,
          currentMs,
          dims
        )
      }

      // Progressive draw-in bookkeeping (live preview only; export renders
      // every frame fully). `revealVisible` collects the ids drawn this frame
      // so the hidden→visible edge can be detected against last frame's set.
      const revealNow = performance.now()
      const revealVisible = new Set<string>()
      const revealByEffect = new Map<string, number>()
      // Longest entrance schedule drawn this frame, so the paused rAF loop
      // keeps ticking through a delayed sequence instead of stopping after the
      // built-in reveal window.
      let maxEnterWindowMs = 0

      // User-drawn VFX effects (E2-β/γ), called once per effect by
      // `paintEffectLayers`, which puts tracked players in front of the ground
      // effects. Works in export too: the erased (transparent) regions let the
      // source video's players show through when FFmpeg composites this overlay.
      // Filtered by per-effect time window (E3-α) and hold scope. Text/timer
      // bboxes are snapshotted so the 'select' tool can hit-test without
      // re-measuring.
      const drawUserEffect = (effect: VfxEffect): boolean => {
        if (!isEffectVisibleInPresentation(effect, currentMs, activeHoldId))
          return false
        const positionsSelectedToolbar =
          !presCtx && effect.id === selectedEffectId
        if (positionsSelectedToolbar) {
          applyEffectToolbarPosition(effectToolbarRef.current, null, canvasDims)
        }
        // Track-anchored effects follow their bound player: translate the
        // effect so its primary point sits at the player's feet this frame.
        // Interpolate sparse detections and bridge a brief track loss; after
        // the grace window the resolver hides the effect instead of leaving it
        // frozen indefinitely at a stale position.
        let drawEffect: VfxEffect = effect
        let trackOpacity = 1
        if (effect.trackId !== undefined) {
          const trackAnchor = getTrackAnchorAt(timeSec, effect.trackId)
          if (!trackAnchor) return false
          const anchored = anchorEffectToFeet(effect, trackAnchor.feet)
          if (!anchored) return false
          drawEffect = anchored
          trackOpacity = trackAnchor.opacity
        }
        // Out of the picture, or not matched to the clip.
        if (effect.kind === 'playerPlate' && !dctx.plates?.has(effect.id)) {
          return false
        }
        // Grow the effect in from tail to tip the moment it appears. Export
        // (presCtx) always draws fully; the reveal clock (re)starts on the
        // hidden→visible edge relative to last frame's `revealVisible` set.
        const hold =
          effect.holdId == null
            ? undefined
            : holds.find(candidate => candidate.id === effect.holdId)
        const entranceSourceMs = hold?.sourceMs ?? effect.startMs ?? 0
        // The live visibility clock drives the built-in reveal, and is also
        // the fallback for an explicit entrance while paused for authoring —
        // presentation time is frozen there, so it cannot advance a sequence.
        let liveElapsedMs = 0
        if (!presCtx) {
          revealVisible.add(effect.id)
          let startedAt = revealStartRef.current.get(effect.id)
          if (
            startedAt === undefined ||
            !prevRevealVisibleRef.current.has(effect.id)
          ) {
            startedAt = revealNow
            revealStartRef.current.set(effect.id, revealNow)
          }
          liveElapsedMs = revealNow - startedAt
        }
        let enterAlpha = 1
        if (effect.enter) {
          // An explicit entrance is authored data: it plays on the same
          // presentation clock in preview and in export, geometry included.
          const spec = clampEnterToHold(effect.enter, hold?.holdDurationMs)
          maxEnterWindowMs = Math.max(maxEnterWindowMs, enterWindowMs(spec))
          const elapsedMs =
            presentationNowMs !== null
              ? Math.max(
                  0,
                  presentationNowMs - sourceToPres(entranceSourceMs, holds)
                )
              : liveElapsedMs
          const state = enterRenderState(
            spec,
            enterChannelFor(effect.kind),
            elapsedMs
          )
          dctx.reveal = state.reveal
          dctx.revealElapsedMs = state.revealElapsedMs
          dctx.revealElapsedFromPresentation = true
          enterAlpha = state.alpha
        } else if (presCtx) {
          // No entrance declared: keep D14's contract — export renders the
          // geometry fully formed and only the built-in ring entrances, which
          // read `revealElapsedMs`, advance across a hold.
          dctx.reveal = 1
          dctx.revealElapsedMs = Math.max(
            0,
            presCtx.animationMs - sourceToPres(entranceSourceMs, holds)
          )
          dctx.revealElapsedFromPresentation = true
        } else {
          dctx.revealElapsedMs = liveElapsedMs
          dctx.revealElapsedFromPresentation = false
          dctx.reveal = revealProgress(liveElapsedMs)
        }
        revealByEffect.set(effect.id, dctx.reveal)
        // Leaving with the freeze: only while its clock runs (a playing hold or
        // the export), never while the frame is paused for editing.
        const exitAlpha =
          hold && hold.id === activeHoldId && presentationNowMs !== null
            ? holdExitAlpha(
                effect,
                hold,
                presentationNowMs - sourceToPres(hold.sourceMs, holds)
              )
            : 1
        ctx.save()
        ctx.globalAlpha *= trackOpacity * enterAlpha * exitAlpha
        toolFor(drawEffect).draw(ctx, drawEffect, dctx)
        ctx.restore()
        // Kept in canvas pixels, where clicks and the toolbar are measured.
        const textBbox =
          drawEffect.kind === 'text'
            ? measureTextEffectBbox(ctx, drawEffect, dims)
            : drawEffect.kind === 'timer'
              ? measureTimerEffectBbox(ctx, drawEffect, dims, currentMs)
              : dctx.plates?.get(drawEffect.id)?.box
        if (textBbox) {
          textBboxRef.current.set(drawEffect.id, {
            x: textBbox.x * scale,
            y: textBbox.y * scale,
            w: textBbox.w * scale,
            h: textBbox.h * scale,
          })
        }
        if (positionsSelectedToolbar) {
          applyEffectToolbarPosition(
            effectToolbarRef.current,
            resolveEffectForToolbar(drawEffect, dctx),
            canvasDims,
            textBboxRef.current.get(effect.id)
          )
        }
        return true
      }

      textBboxRef.current.clear()
      paintEffectLayers(ctx, effects, dctx, drawUserEffect)

      // Commit this frame's visibility for next frame's edge detection, and
      // drop clocks for effects that went away so their next appearance replays
      // the grow. Skipped during export so its off-time frames don't pollute
      // the live reveal state.
      if (!presCtx) {
        prevRevealVisibleRef.current = revealVisible
        visibleEffectIdsRef.current = revealVisible
        const hiddenNow =
          selectedEffectId && !revealVisible.has(selectedEffectId)
            ? selectedEffectId
            : null
        if (hiddenNow !== hiddenSelectionRef.current) {
          hiddenSelectionRef.current = hiddenNow
          setHiddenSelectionId(hiddenNow)
        }
        for (const id of revealStartRef.current.keys()) {
          if (!revealVisible.has(id)) revealStartRef.current.delete(id)
        }
      }

      // Man-mark pick-in-progress: show the chosen defender's blue ring while
      // the analyst is clicking the attacker, so the two-step selection reads.
      if (!presCtx && frame) {
        const vfx = useVfxStore.getState()
        if (
          vfx.selectedTool === 'manMark' &&
          vfx.manMarkPendingDefenderId !== null
        ) {
          drawDefenderPreview(
            ctx,
            frame.detections,
            vfx.manMarkPendingDefenderId,
            dctx,
            vfx.defaults.manMark.ringStyle
          )
        }
      }

      if (preview) {
        // The drag preview is fully WYSIWYG: same colour, width, head, dash
        // and shape the committed effect will have — so what you see while
        // drawing is what lands on pointer-up. Arrow shapes read their own
        // remembered look (straight / dribble / lob).
        const vfx = useVfxStore.getState()
        if (preview.kind === 'arrow') {
          const shape =
            vfx.activeArrowShape === 'dribble'
              ? vfx.defaults.dribble
              : vfx.defaults.straight
          drawArrow(
            ctx,
            {
              id: 'preview',
              kind: 'arrow',
              start: preview.start,
              end: preview.end,
              color: colorWithAlpha(shape.color, 0.95),
              width: shape.width,
              head: shape.head,
              dashed: shape.dashed,
              wavy: vfx.activeArrowShape === 'dribble',
              ...(shape.showDistance ? { showDistance: true } : {}),
            },
            dctx
          )
        } else if (preview.kind === 'arc3d') {
          const { arc3d, lob } = useVfxStore.getState().defaults
          drawArc3d(
            ctx,
            {
              id: 'preview',
              kind: 'arc3d',
              start: preview.start,
              end: preview.end,
              color: colorWithAlpha(lob.color, 0.95),
              arcHeightM: arc3d.arcHeightM,
              shaftWidthM: widthToShaftM(lob.width),
              dashed: lob.dashed,
              ...(lob.showDistance ? { showDistance: true } : {}),
            },
            dctx
          )
        } else if (preview.kind === 'terrainLine') {
          drawTerrainLine(
            ctx,
            {
              id: 'preview',
              kind: 'terrainLine',
              a: preview.start,
              b: preview.end,
              color: vfx.defaults.terrainLine.color,
              width: vfx.defaults.terrainLine.width,
            },
            dctx
          )
        }
      }

      const freeFormDraft = presCtx ? null : freeFormDraftRef.current
      if (freeFormDraft && freeFormDraft.length > 1) {
        const { defaults } = useVfxStore.getState()
        strokeFreeForm(
          ctx,
          freeFormDraft,
          colorWithAlpha(defaults.freeForm.color, 0.95),
          defaults.freeForm.width,
          dims
        )
      }

      const movePlayerDraft = presCtx ? null : movePlayerDraftRef.current
      if (movePlayerDraft) {
        drawMovePlayer(ctx, movePlayerDraft, { ...dctx, reveal: 1 })
      }

      // Selection outline — always drawn on top of the
      // effects themselves so it isn't occluded by neighbours. The
      // currentMs lets the outline track interpolated arrow positions.
      if (selectedEffectId && !followConfirmActive) {
        const selected = effects.find(e => e.id === selectedEffectId)
        // Skip the dashed outline for:
        //  - Halo / Spotlight (kind 'spotlight'): their own ring + the floating
        //    toolbar already read as selected, so the extra circle just clutters
        //    the pitch — even when static.
        //  - any following ("dynamic") effect: it renders at the player's feet
        //    while its stored pose sits at the original un-followed spot, which
        //    would leave a stray dashed ring on empty grass. A player plate has
        //    no stored pose; its outline is the plate that was just drawn.
        //  - an effect that isn't painted on this frame: its window (or freeze
        //    hold) has passed, so an outline would be a dashed box around
        //    nothing. Export always outlines nothing anyway.
        if (
          selected &&
          selected.kind !== 'spotlight' &&
          (selected.kind === 'playerPlate' || !isDynamicEffect(selected)) &&
          (presCtx != null || revealVisible.has(selected.id)) &&
          (!(
            selected.kind === 'visionCone' || selected.kind === 'terrainLine'
          ) ||
            (revealByEffect.get(selected.id) ?? 1) >= 1)
        ) {
          inCanvasPixels(() =>
            drawSelectionOutline(
              ctx,
              selected,
              { ...dctx, dims: canvasDims },
              textBboxRef.current
            )
          )
        }
      }

      // Authoring-only confirmation of player bindings. Resolve through the
      // exact-time grace-aware anchor used by the effect itself; export passes
      // `presCtx` and deliberately never receives these UI dots.
      if (
        !presCtx &&
        (overlayHandleRef.current?.video?.paused ?? true) &&
        selectedEffectId &&
        revealVisible.has(selectedEffectId)
      ) {
        const selected = effects.find(effect => effect.id === selectedEffectId)
        if (selected) {
          inCanvasPixels(() =>
            drawTrackLockIndicators(ctx, selected, {
              ...dctx,
              dims: canvasDims,
            })
          )
        }
      }

      // Zone draft preview — lower-opacity fill, vertex dots, dashed tail
      // to the live cursor.
      if (zoneDraft && zoneDraft.points.length > 0) {
        const { defaults } = useVfxStore.getState()
        const draftHex = defaults.zone.color
        const draftStroke = colorWithAlpha(defaults.zone.strokeColor, 0.95)
        const draftFill = colorWithAlpha(
          draftHex,
          TACTICAL_AREA_FILL_ALPHA * 0.6
        )
        strokeZone(
          ctx,
          {
            points: zoneDraft.points,
            fill: draftFill,
            fillStyle: defaults.zone.fillStyle,
            stroke: draftStroke,
            strokeWidth: 2,
          },
          dims
        )
        ctx.save()
        ctx.fillStyle = draftStroke
        for (const [index, p] of zoneDraft.points.entries()) {
          if (zoneDraft.trackIds[index] !== null) {
            strokeGroundRing(
              ctx,
              p[0] * dims.width,
              p[1] * dims.height,
              groundRing(p, 0.7, dctx),
              defaults.zone.strokeColor
            )
          } else {
            ctx.beginPath()
            ctx.arc(p[0] * dims.width, p[1] * dims.height, 4, 0, Math.PI * 2)
            ctx.fill()
          }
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

      // Point-chain draft preview (linked rings / formation area / vision cone).
      if (linkedRingsDraft && linkedRingsDraft.nodes.length > 0) {
        const { defaults } = useVfxStore.getState()
        const chainTool = selectedTool
        if (chainTool === 'visionCone') {
          // Cone-in-progress: red edges from the apex (first click) to each
          // placed point + a dashed edge to the live cursor, with dot handles.
          const nodes = linkedRingsDraft.nodes
          const apex = nodes[0]?.center
          if (apex) {
            const ax = apex[0] * dims.width
            const ay = apex[1] * dims.height
            ctx.save()
            ctx.strokeStyle = colorWithAlpha(defaults.visionCone.color, 0.95)
            ctx.fillStyle = 'rgba(255, 255, 255, 0.9)'
            ctx.lineWidth = 2
            ctx.lineCap = 'round'
            for (let i = 1; i < nodes.length; i++) {
              const p = nodes[i]?.center
              if (!p) continue
              ctx.beginPath()
              ctx.moveTo(ax, ay)
              ctx.lineTo(p[0] * dims.width, p[1] * dims.height)
              ctx.stroke()
            }
            if (linkedRingsDraft.cursor) {
              ctx.setLineDash([5, 4])
              ctx.beginPath()
              ctx.moveTo(ax, ay)
              ctx.lineTo(
                linkedRingsDraft.cursor[0] * dims.width,
                linkedRingsDraft.cursor[1] * dims.height
              )
              ctx.stroke()
              ctx.setLineDash([])
            }
            for (const n of nodes) {
              ctx.beginPath()
              ctx.arc(
                n.center[0] * dims.width,
                n.center[1] * dims.height,
                4,
                0,
                Math.PI * 2
              )
              ctx.fill()
            }
            ctx.restore()
          }
        } else {
          // Ring chain (rings + connecting line, via the real drawer so bound
          // nodes already follow their player); formation area also fills the
          // enclosed polygon. Then a dashed tail from the last node to the
          // cursor.
          if (chainTool === 'formationArea') {
            drawFormationArea(
              ctx,
              {
                id: 'formation-area-draft',
                kind: 'formationArea',
                nodes: linkedRingsDraft.nodes,
                color: defaults.formationArea.color,
                radiusM: defaults.linkedRings.radiusM,
                ringStyle: defaults.formationArea.ringStyle,
                ...(defaults.formationArea.showDistance
                  ? { showDistance: true }
                  : {}),
              },
              {
                ...dctx,
                reveal: 1,
                revealElapsedMs: undefined,
                revealElapsedFromPresentation: false,
              }
            )
          } else {
            drawLinkedRings(
              ctx,
              {
                id: 'linked-rings-draft',
                kind: 'linkedRings',
                nodes: linkedRingsDraft.nodes,
                color: defaults.linkedRings.color,
                radiusM: defaults.linkedRings.radiusM,
                ringStyle: defaults.linkedRings.ringStyle,
                ...(defaults.linkedRings.showDistance
                  ? { showDistance: true }
                  : {}),
              },
              {
                ...dctx,
                reveal: 1,
                revealElapsedMs: undefined,
                revealElapsedFromPresentation: false,
              }
            )
          }
          const centers = resolveRingCenters(
            linkedRingsDraft.nodes,
            dctx.detections
          )
          const last = centers[centers.length - 1]
          if (linkedRingsDraft.cursor && last) {
            ctx.save()
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)'
            ctx.lineWidth = 1.5
            ctx.setLineDash([5, 4])
            ctx.beginPath()
            ctx.moveTo(last[0] * dims.width, last[1] * dims.height)
            ctx.lineTo(
              linkedRingsDraft.cursor[0] * dims.width,
              linkedRingsDraft.cursor[1] * dims.height
            )
            ctx.stroke()
            ctx.restore()
          }
        }
      }

      ctx.restore()
      if (presCtx) return false
      const vfx = useVfxStore.getState()
      return (
        // A freeze plays on its own clock, slower than wall time at a reduced
        // playback rate. Timed by the wall clock below, redrawing stopped
        // before the entrances were done and froze them half-drawn.
        playingHold != null ||
        hasContinuousPausedEffectAnimation(effects, revealVisible) ||
        hasContinuousPausedDraftAnimation({
          hasDraft: linkedRingsDraft != null,
          selectedTool: vfx.selectedTool,
          linkedRingsShowDistance: vfx.defaults.linkedRings.showDistance,
          formationAreaShowDistance: vfx.defaults.formationArea.showDistance,
        }) ||
        anyRevealInProgress(
          revealStartRef.current,
          performance.now(),
          Math.max(MAX_REVEAL_DURATION_MS, maxEnterWindowMs)
        )
      )
    },
    // All dynamic inputs flow through `drawStateRef.current` so this
    // callback's identity stays stable across re-renders — that's what
    // prevents VideoOverlay's `useEffect([onFrame])` from firing on
    // every pointermove during a drag.  `calibrationRef` is a stable
    // ref object so its inclusion is a no-op at runtime; it's only
    // here to satisfy exhaustive-deps now that the ref comes from the
    // useAutoTrackingPipeline hook rather than a local useRef call.
    // `syncInterpolatedCalibration` and `holdTick` are stable
    // useCallback([])s — listed for exhaustive-deps without causing
    // drawFrame to rebuild.
    [calibrationRef, syncInterpolatedCalibration, holdTick]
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
    const w = sourceVideoSize?.width ?? 1
    const h = sourceVideoSize?.height ?? 1
    return [nx * w, ny * h]
  }

  // Hit-test the working-point handles; returns the closest id within the CSS
  // pixel threshold, or null. Mirrors the arrow-handle affordance.
  const CALIB_HANDLE_HIT_CSS = 14
  const hitTestCalibHandle = (
    e: React.PointerEvent<HTMLCanvasElement>
  ): string | null => {
    if (!sourceVideoSize) return null
    const rect = e.currentTarget.getBoundingClientRect()
    const px = e.clientX - rect.left
    const py = e.clientY - rect.top
    const scaleX = rect.width / sourceVideoSize.width
    const scaleY = rect.height / sourceVideoSize.height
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

  // Per-frame calibration on demand (for commit-time field capture on the
  // grass-locked zones) — same source the draw loop uses.
  const computeFrameCalibration = (): FieldCalibration | null => {
    const timeMs = Math.max(
      0,
      (overlayHandleRef.current?.video?.currentTime ?? 0) * 1000
    )
    return (
      calibrationFromCornerSeries(trackSeriesRef.current ?? [], timeMs) ??
      interpCalibRef.current ??
      calibrationRef.current
    )
  }

  // Per-player FIFA-field (105×68 m) positions at `timeSec`, keyed by trackId,
  // for the AI Tracking readout. Uses the same per-frame calibration the
  // overlay draws with and the clip's true source pixel dims — so the numbers
  // are the players' pitch positions, independent of camera pan/zoom. The
  // drawFrame loop keeps interpCalibRef fresh while the tab is open.
  const getFieldPositions = useCallback(
    (timeSec: number): Map<number, FieldPosition> | null => {
      const frame = getFrameAt(timeSec)
      if (!frame) return null
      const timeMs = Math.max(0, timeSec * 1000)
      const calib =
        calibrationFromCornerSeries(trackSeriesRef.current ?? [], timeMs) ??
        interpCalibRef.current ??
        calibrationRef.current
      const source = sourceDimsRef.current
      if (!calib || !source) return null
      return projectPlayersToField(frame.detections, calib, source)
    },
    [getFrameAt, calibrationRef]
  )

  // The match data around the clip may still have to be read; the plate starts
  // on the frame that was clicked all the same.
  const placePlayerPlate = async (point: Vec2Norm) => {
    const timeSec = overlayHandleRef.current?.video?.currentTime ?? 0
    const startMs = currentSourceMs()
    if (startMs === undefined || !projectId || !selectedClip) return
    const box = hitTestVisiblePlayerAt(
      drawStateRef.current.getFrameAt(timeSec)?.detections ?? [],
      point
    )
    const [match, roster] = await Promise.all([
      preparePlayerMatchAt(timeSec, true),
      commands.loadActiveProviderAnalysisData(projectId),
    ])
    const store = useVfxStore.getState()
    const movedOn =
      selectedClipPathRef.current !== selectedClip.path ||
      store.selectedTool !== 'playerPlate'
    if (movedOn || match === null) return
    if (match === 'no-boxes') {
      const { status } = await ensureTrackingForFollow({
        projectId,
        videoId: selectedClip.name,
        videoPath: selectedClip.path,
      })
      toast.info(t(FOLLOW_TRACKING_MESSAGE[status]))
      return
    }
    if (typeof match === 'string') {
      toast.warning(t(PLAYER_MATCH_PROBLEM[match]))
      return
    }
    const player = box && match.playerAt(detectionFeet(box), timeSec * 1000)
    if (!player) {
      toast.info(
        t(
          box
            ? 'telestration.vfx.playerPlateUnknown'
            : 'telestration.vfx.trackNeedsPlayer'
        )
      )
      return
    }
    const present = plateFrom(store.effects, player, startMs)
    if (present) {
      if ((present.startMs ?? 0) > startMs) {
        store.updateEffect(present.id, { startMs })
      }
      store.setTool('select')
      store.selectEffect(present.id)
      return
    }
    store.addEffect({
      ...makePlayerPlate(
        player,
        roster.status === 'ok' ? roster.data : null,
        store.defaults.playerPlate
      ),
      startMs,
    })
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return
    // Move Player is a normal telestration gesture, not a calibration edit.
    // Handle it before the calibration branch so selecting the tool always
    // starts a drag from a visible detected player.
    if (selectedTool === 'movePlayer') {
      const point = toNormalized(e)
      const video = overlayHandleRef.current?.video
      const detections = drawStateRef.current.getFrameAt(
        video?.currentTime ?? 0
      )?.detections
      if (!video) {
        toast.info(t('telestration.vfx.movePlayerNeedsPlayer'))
        return
      }
      const result = createMovePlayerDraft(video, detections ?? [], point)
      if (result.status === 'no-player') {
        toast.info(t('telestration.vfx.movePlayerNeedsPlayer'))
        return
      }
      if (result.status === 'capture-failed') {
        toast.error(t('telestration.vfx.movePlayerCaptureFailed'))
        return
      }
      movePlayerDraftRef.current = result.effect
      e.currentTarget.setPointerCapture(e.pointerId)
      overlayHandleRef.current?.tickOnce()
      return
    }
    if (calibActive) {
      handleCalibrationPointerDown(e)
      return
    }
    // Man-marking: click the defender first (blue), then the attacker (red).
    // Both are picked by clicking the player; a connecting line + halos then
    // follow the pair every frame.
    if (selectedTool === 'manMark') {
      const point = toNormalized(e)
      const dets = drawStateRef.current.getFrameAt(
        overlayHandleRef.current?.video?.currentTime ?? 0
      )?.detections
      const player = dets ? hitTestPlayerAt(dets, point) : null
      if (player?.trackId === undefined) return
      const store = useVfxStore.getState()
      const pending = store.manMarkPendingDefenderId
      if (pending === null) {
        store.setManMarkPendingDefender(player.trackId) // defender picked
      } else if (pending === player.trackId) {
        store.setManMarkPendingDefender(null) // clicked same player → cancel
      } else {
        const defender = dets?.find(detection => detection.trackId === pending)
        if (!defender) {
          toast.info(t('telestration.vfx.trackNeedsPlayer'))
          return
        }
        store.addEffect(
          {
            id: crypto.randomUUID(),
            kind: 'manMark',
            defenderTrackId: pending,
            attackerTrackId: player.trackId,
            tracking: false,
            defenderCenter: detectionFeet(defender),
            attackerCenter: detectionFeet(player),
            ringStyle: store.defaults.manMark.ringStyle,
            ...(store.defaults.manMark.showDistance
              ? { showDistance: true }
              : {}),
          },
          { holdAtMs: holdAtMsIfPaused() }
        )
        store.setManMarkPendingDefender(null)
      }
      overlayHandleRef.current?.tickOnce()
      return
    }
    if (selectedTool === 'playerPlate') {
      void placePlayerPlate(toNormalized(e))
      return
    }
    if (selectedTool === 'spotlight') {
      // Place a spotlight (Halo = ring, Spotlight = beam). Clicking a tracked
      // player binds it to that track so it follows the feet each frame (via
      // anchorEffectToFeet); clicking empty grass drops a static ring at the
      // point. Either way it can be re-bound / unbound later from the toolbar.
      // Halo / Spotlight are created STATIC. A click inside a visible player
      // snaps to their feet for clean placement without binding; following is
      // still an explicit toolbar opt-in — see bindOrPickFollow.
      const point = toNormalized(e)
      const detections = drawStateRef.current.getFrameAt(
        overlayHandleRef.current?.video?.currentTime ?? 0
      )?.detections
      const center = snapPointToVisiblePlayerFeet(detections ?? [], point)
      const { defaults } = useVfxStore.getState()
      useVfxStore.getState().addEffect(
        {
          id: crypto.randomUUID(),
          kind: 'spotlight',
          center,
          variant: defaults.spotlight.variant,
          color: defaults.spotlight.color[defaults.spotlight.variant],
          radiusM: defaults.spotlight.radiusM,
          ringStyle: defaults.spotlight.ringStyle[defaults.spotlight.variant],
          ...(defaults.spotlight.trailEnabled[defaults.spotlight.variant]
            ? {
                trail: {
                  durationMs: defaults.spotlight.trailDurationMs,
                },
              }
            : {}),
        },
        { holdAtMs: holdAtMsIfPaused() }
      )
      overlayHandleRef.current?.tickOnce()
      return
    }
    if (selectedTool === 'freeForm') {
      freeFormDraftRef.current = [toNormalized(e)]
      e.currentTarget.setPointerCapture(e.pointerId)
      overlayHandleRef.current?.tickOnce()
      return
    }
    if (selectedTool === 'timer') {
      const video = overlayHandleRef.current?.video
      const sourceMs = Math.max(0, (video?.currentTime ?? 0) * 1000)
      const { defaults } = useVfxStore.getState()
      // Timers always live on the source timeline. Deliberately omit
      // `holdAtMs`: a freeze-frame hold must not scope the timer or add its
      // presentation-only duration to the recorded value.
      useVfxStore.getState().addEffect({
        id: crypto.randomUUID(),
        kind: 'timer',
        pos: toNormalized(e),
        color: colorWithAlpha(defaults.timer.color, 0.98),
        fontSize: defaults.timer.fontSize,
        segments: [],
        startMs: sourceMs,
      })
      overlayHandleRef.current?.tickOnce()
      return
    }
    if (
      selectedTool === 'arrow' ||
      selectedTool === 'arc3d' ||
      selectedTool === 'terrainLine'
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
      useVfxStore.getState().addEffect(
        {
          id: crypto.randomUUID(),
          kind: 'magnifier',
          center,
          radius: defaults.magnifier.radius,
          zoom: defaults.magnifier.zoom,
          border: defaults.magnifier.color,
        },
        { holdAtMs: holdAtMsIfPaused() }
      )
      return
    }
    if (selectedTool === 'linkedRings' || selectedTool === 'formationArea') {
      // Each click appends a ring node to the shared chain draft; Enter commits
      // (linked rings ≥2, formation area ≥3), Esc cancels. Clicking a tracked
      // player snaps the ring to their feet so it sits on the grass, but the
      // node stays STATIC: following is an explicit opt-in via the toolbar's
      // crosshair, matching Halo / Spotlight / Magnifier. That also keeps a
      // freshly drawn chain a static freeze drawing, so its action bar offers
      // the display-duration control like the rest of the Common tools.
      const point = toNormalized(e)
      const dets = drawStateRef.current.getFrameAt(
        overlayHandleRef.current?.video?.currentTime ?? 0
      )?.detections
      useVfxStore.getState().addLinkedRingNode({
        center: snapPointToVisiblePlayerFeet(dets ?? [], point),
      })
      overlayHandleRef.current?.tickOnce()
      return
    }
    if (selectedTool === 'visionCone') {
      // Static three-click cone: apex → left edge → right edge. Points are plain
      // (no player binding); the third click auto-commits. Esc cancels a partial.
      const store = useVfxStore.getState()
      store.addLinkedRingNode({ center: toNormalized(e) })
      const draft = useVfxStore.getState().linkedRingsDraft
      if (draft && draft.nodes.length >= 3) {
        store.commitVisionCone(holdAtMsIfPaused())
      }
      overlayHandleRef.current?.tickOnce()
      return
    }
    if (selectedTool === 'zone') {
      const point = toNormalized(e)
      const detections = drawStateRef.current.getFrameAt(
        overlayHandleRef.current?.video?.currentTime ?? 0
      )?.detections
      const player = detections ? hitTestPlayerAt(detections, point) : null
      useVfxStore
        .getState()
        .addZonePoint(player ? detectionFeet(player) : point, player?.trackId)
      overlayHandleRef.current?.tickOnce()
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

      // A follow-player pick is one-shot and takes precedence over effect
      // hit-testing. Common effects usually overlap the player they should
      // follow; testing the effect first made the player impossible to select.
      if (trackPickHint && selectedEffectId) {
        const detections = drawStateRef.current.getFrameAt(
          overlayHandleRef.current?.video?.currentTime ?? 0
        )?.detections
        const player = detections ? hitTestPlayerAt(detections, point) : null
        if (player?.trackId === undefined) {
          toast.info(t('telestration.vfx.trackNeedsPlayer'))
          return
        }
        const store = useVfxStore.getState()
        const selected = store.effects.find(
          effect => effect.id === selectedEffectId
        )
        if (!selected || !isTrackableEffect(selected)) return
        store.bindEffectToTrack(selected.id, player.trackId, currentSourceMs())
        setTrackPickHint(false)
        // Start playback so the freshly-bound follow is visible immediately.
        void overlayHandleRef.current?.video?.play()
        overlayHandleRef.current?.tickOnce()
        return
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
          if (sd < ADJUSTMENT_HANDLE_HIT_RADIUS_PX && sd <= ed) {
            useVfxStore.getState().beginGesture()
            endpointDragRef.current = {
              effectId: selected.id,
              which: 'start',
            }
            e.currentTarget.setPointerCapture(e.pointerId)
            return
          }
          if (ed < ADJUSTMENT_HANDLE_HIT_RADIUS_PX) {
            useVfxStore.getState().beginGesture()
            endpointDragRef.current = { effectId: selected.id, which: 'end' }
            e.currentTarget.setPointerCapture(e.pointerId)
            return
          }
          // Curve handle: dragging its compact circle bends the shaft by moving
          // the quadratic control point. It rides the animation delta for
          // keyframed arrows, matching where drawSelection paints it. Wavy
          // (Dribble) arrows have no curve handle.
          if (!selected.wavy) {
            const [smx, smy] = arrowMidHandle(selected)
            const mnx =
              smx +
              (start[0] + end[0] - selected.start[0] - selected.end[0]) / 2
            const mny =
              smy +
              (start[1] + end[1] - selected.start[1] - selected.end[1]) / 2
            const md = Math.hypot(
              (point[0] - mnx) * dimsApprox.width,
              (point[1] - mny) * dimsApprox.height
            )
            if (md < ADJUSTMENT_HANDLE_HIT_RADIUS_PX) {
              useVfxStore.getState().beginGesture()
              endpointDragRef.current = { effectId: selected.id, which: 'mid' }
              e.currentTarget.setPointerCapture(e.pointerId)
              return
            }
          }
        }
        // Lob (arc3d): launch/landing endpoint handles, then the height handle.
        if (selected && selected.kind === 'arc3d') {
          const sxp = selected.start[0] * dimsApprox.width
          const syp = selected.start[1] * dimsApprox.height
          const exp = selected.end[0] * dimsApprox.width
          const eyp = selected.end[1] * dimsApprox.height
          const ppx = point[0] * dimsApprox.width
          const ppy = point[1] * dimsApprox.height
          if (
            Math.hypot(ppx - sxp, ppy - syp) < ADJUSTMENT_HANDLE_HIT_RADIUS_PX
          ) {
            useVfxStore.getState().beginGesture()
            endpointDragRef.current = { effectId: selected.id, which: 'start' }
            e.currentTarget.setPointerCapture(e.pointerId)
            return
          }
          if (
            Math.hypot(ppx - exp, ppy - eyp) < ADJUSTMENT_HANDLE_HIT_RADIUS_PX
          ) {
            useVfxStore.getState().beginGesture()
            endpointDragRef.current = { effectId: selected.id, which: 'end' }
            e.currentTarget.setPointerCapture(e.pointerId)
            return
          }
          const apex = computeArc3dApex(
            selected.start,
            selected.end,
            selected.arcHeightM,
            computeFrameCalibration(),
            sourceDimsRef.current,
            dimsApprox
          )
          if (apex) {
            const hd = Math.hypot(ppx - apex.apex[0], ppy - apex.apex[1])
            if (hd < ADJUSTMENT_HANDLE_HIT_RADIUS_PX) {
              useVfxStore.getState().beginGesture()
              arcHeightDragRef.current = { effectId: selected.id }
              e.currentTarget.setPointerCapture(e.pointerId)
              return
            }
          }
        }
        // Terrain line: endpoint handles let the user re-adjust the line's
        // length/angle. Detect against the DRAWN endpoints (the grass-locked
        // field position projected through the current calibration) so the
        // handles sit on the visible line even after a camera pan.
        if (selected && selected.kind === 'terrainLine') {
          const calib = computeFrameCalibration()
          const src = sourceDimsRef.current
          const drawnPx = (
            norm: Vec2Norm,
            field: readonly [number, number] | undefined
          ): [number, number] => {
            if (calib && src && src.width > 0 && field) {
              const c = fieldMToCanvas(
                field,
                calib.inverseHomography as unknown as Homography,
                src,
                dimsApprox
              )
              if (c) return c
            }
            return [norm[0] * dimsApprox.width, norm[1] * dimsApprox.height]
          }
          const [axp, ayp] = drawnPx(selected.a, selected.aField)
          const [bxp, byp] = drawnPx(selected.b, selected.bField)
          const ppx = point[0] * dimsApprox.width
          const ppy = point[1] * dimsApprox.height
          if (
            Math.hypot(ppx - axp, ppy - ayp) < ADJUSTMENT_HANDLE_HIT_RADIUS_PX
          ) {
            useVfxStore.getState().beginGesture()
            endpointDragRef.current = { effectId: selected.id, which: 'start' }
            e.currentTarget.setPointerCapture(e.pointerId)
            return
          }
          if (
            Math.hypot(ppx - bxp, ppy - byp) < ADJUSTMENT_HANDLE_HIT_RADIUS_PX
          ) {
            useVfxStore.getState().beginGesture()
            endpointDragRef.current = { effectId: selected.id, which: 'end' }
            e.currentTarget.setPointerCapture(e.pointerId)
            return
          }
        }
        // Vision Cone: all three persisted vertices are independently
        // adjustable after creation. Keep a generous invisible hit target even
        // though the visible circles are intentionally compact.
        if (selected && selected.kind === 'visionCone') {
          const which = hitTestVisionConeControlPoint(
            selected,
            point,
            dimsApprox,
            ADJUSTMENT_HANDLE_HIT_RADIUS_PX
          )
          if (which) {
            useVfxStore.getState().beginGesture()
            endpointDragRef.current = { effectId: selected.id, which }
            e.currentTarget.setPointerCapture(e.pointerId)
            return
          }
        }

        // Grab anywhere inside the selected effect's dashed box → move it whole.
        // Only while it's actually on this frame — an off-frame drawing is
        // invisible and must not be draggable by its old screen box.
        if (
          selected &&
          isMovableEffect(selected) &&
          visibleEffectIdsRef.current.has(selected.id)
        ) {
          const apexPx =
            selected.kind === 'arc3d'
              ? (computeArc3dApex(
                  selected.start,
                  selected.end,
                  selected.arcHeightM,
                  computeFrameCalibration(),
                  sourceDimsRef.current,
                  dimsApprox
                )?.apex ?? null)
              : null
          const bounds = effectBoundsPx(
            selected,
            dimsApprox,
            textBboxRef.current.get(selected.id),
            apexPx
          )
          if (bounds) {
            const ppx = point[0] * dimsApprox.width
            const ppy = point[1] * dimsApprox.height
            const M = 8
            if (
              ppx >= bounds.minX - M &&
              ppx <= bounds.maxX + M &&
              ppy >= bounds.minY - M &&
              ppy <= bounds.maxY + M
            ) {
              useVfxStore.getState().beginGesture()
              moveDragRef.current = { effectId: selected.id, last: point }
              e.currentTarget.setPointerCapture(e.pointerId)
              return
            }
          }
        }
      }

      const hit = hitTestEffects(
        effects.filter(eff => visibleEffectIdsRef.current.has(eff.id)),
        point,
        dimsApprox,
        textBboxRef.current,
        12,
        currentHitTestContext()
      )
      if (hit) {
        useVfxStore.getState().selectEffect(hit.id)
        return
      }
      // No effect under the cursor → maybe a player box. Reuse the select tool
      // to bind the currently selected trackable effect to that player.
      const dets = drawStateRef.current.getFrameAt(
        overlayHandleRef.current?.video?.currentTime ?? 0
      )?.detections
      const player = dets ? hitTestPlayerAt(dets, point) : null
      if (player?.trackId !== undefined) {
        const store = useVfxStore.getState()
        if (store.selectedEffectId) {
          const sel = store.effects.find(
            eff => eff.id === store.selectedEffectId
          )
          if (!sel || !isTrackableEffect(sel)) return
          // Toggle: clicking the already-bound player unbinds the effect.
          if (sel.trackId === player.trackId) {
            store.updateEffect(store.selectedEffectId, { trackId: undefined })
          } else {
            store.bindEffectToTrack(
              store.selectedEffectId,
              player.trackId,
              currentSourceMs()
            )
          }
          overlayHandleRef.current?.tickOnce()
          return
        }
      }
      useVfxStore.getState().selectEffect(null)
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
    if (selectedTool === 'movePlayer' && movePlayerDraftRef.current) {
      movePlayerDraftRef.current = {
        ...movePlayerDraftRef.current,
        target: toNormalized(e),
      }
      overlayHandleRef.current?.tickOnce()
      return
    }
    if (moveDragRef.current) {
      const drag = moveDragRef.current
      const point = toNormalized(e)
      const dx = point[0] - drag.last[0]
      const dy = point[1] - drag.last[1]
      if (dx !== 0 || dy !== 0) {
        useVfxStore.getState().moveEffectBy(drag.effectId, dx, dy)
        drag.last = point
      }
      return
    }
    if (endpointDragRef.current) {
      const drag = endpointDragRef.current
      const point = toNormalized(e)
      const eff = useVfxStore
        .getState()
        .effects.find(x => x.id === drag.effectId)
      if (!eff) return
      if (
        eff.kind === 'visionCone' &&
        (drag.which === 'apex' ||
          drag.which === 'left' ||
          drag.which === 'right')
      ) {
        useVfxStore
          .getState()
          .updateEffect<'visionCone'>(eff.id, { [drag.which]: point })
        return
      }
      // Lob endpoints translate directly (no keyframes / curve on arc3d).
      if (
        eff.kind === 'arc3d' &&
        (drag.which === 'start' || drag.which === 'end')
      ) {
        useVfxStore.getState().updateEffect(eff.id, {
          [drag.which]: point,
        } as Partial<Extract<VfxEffect, { kind: 'arc3d' }>>)
        return
      }
      // Terrain-line endpoints: move the dragged end and drop the grass-lock so
      // the line follows live; it re-locks to the grass on pointer-up.
      if (
        eff.kind === 'terrainLine' &&
        (drag.which === 'start' || drag.which === 'end')
      ) {
        const patch =
          drag.which === 'start'
            ? { a: point, aField: undefined, bField: undefined }
            : { b: point, aField: undefined, bField: undefined }
        useVfxStore.getState().updateEffect<'terrainLine'>(eff.id, patch)
        return
      }
      if (eff.kind !== 'arrow') return
      const currentMs =
        (overlayHandleRef.current?.video?.currentTime ?? 0) * 1000
      if (drag.which === 'mid') {
        writeArrowMid(eff, point, currentMs)
        return
      }
      if (drag.which !== 'start' && drag.which !== 'end') return
      writeArrowEndpoint(eff, drag.which, point, currentMs)
      return
    }
    if (arcHeightDragRef.current) {
      const arc = useVfxStore
        .getState()
        .effects.find(eff => eff.id === arcHeightDragRef.current?.effectId)
      if (!arc || arc.kind !== 'arc3d') return
      const rect = e.currentTarget.getBoundingClientRect()
      const dimsApprox = { width: rect.width, height: rect.height }
      // Pass 0 for arcHeightM: we only need groundMid + scaleMid, which don't
      // depend on the current height.
      const apex = computeArc3dApex(
        arc.start,
        arc.end,
        0,
        computeFrameCalibration(),
        sourceDimsRef.current,
        dimsApprox
      )
      if (!apex) return
      const cursorY = e.clientY - rect.top
      const h = apexYToArcHeightM(cursorY, apex.groundMid[1], apex.scaleMid)
      useVfxStore.getState().updateEffect(arc.id, { arcHeightM: h })
      return
    }
    // Select tool at rest: a normal arrow cursor over empty pitch, flipping to
    // 'move' only when hovering an effect (or 'pointer' over a selectable
    // player) — so the crosshair no longer covers the whole video.
    if (selectedTool === 'select') {
      const rect = e.currentTarget.getBoundingClientRect()
      const point = toNormalized(e)
      const dimsApprox = {
        width: rect.width,
        height: rect.height,
        dpr: window.devicePixelRatio || 1,
      }
      const overEffect = hitTestEffects(
        effects.filter(eff => visibleEffectIdsRef.current.has(eff.id)),
        point,
        dimsApprox,
        textBboxRef.current,
        12,
        currentHitTestContext()
      )
      let cursor = ''
      if (overEffect) {
        cursor = 'move'
      } else {
        const dets = drawStateRef.current.getFrameAt(
          overlayHandleRef.current?.video?.currentTime ?? 0
        )?.detections
        if (dets && hitTestPlayerAt(dets, point)?.trackId !== undefined) {
          cursor = 'pointer'
        }
      }
      e.currentTarget.style.cursor = cursor
      return
    }
    if (selectedTool === 'freeForm' && freeFormDraftRef.current) {
      const point = toNormalized(e)
      const draft = freeFormDraftRef.current
      const last = draft[draft.length - 1]
      const rect = e.currentTarget.getBoundingClientRect()
      if (
        last &&
        Math.hypot(
          (point[0] - last[0]) * rect.width,
          (point[1] - last[1]) * rect.height
        ) >= 2
      ) {
        draft.push(point)
        overlayHandleRef.current?.tickOnce()
      }
      return
    }
    if (
      (selectedTool === 'arrow' ||
        selectedTool === 'arc3d' ||
        selectedTool === 'terrainLine') &&
      arrowDragRef.current
    ) {
      useVfxStore.getState().setPreview({
        kind: selectedTool,
        start: arrowDragRef.current,
        end: toNormalized(e),
      })
    } else if (selectedTool === 'zone') {
      useVfxStore.getState().setZoneCursor(toNormalized(e))
    } else if (
      selectedTool === 'linkedRings' ||
      selectedTool === 'formationArea' ||
      selectedTool === 'visionCone'
    ) {
      useVfxStore.getState().setLinkedRingsCursor(toNormalized(e))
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
      // Capture each vertex's pitch-metre position (when calibrated) so the
      // zone locks to the grass with perspective. Refs only → no effect deps.
      const draft = useVfxStore.getState().zoneDraft
      const timeMs = Math.max(
        0,
        (overlayHandleRef.current?.video?.currentTime ?? 0) * 1000
      )
      const calib =
        calibrationFromCornerSeries(trackSeriesRef.current ?? [], timeMs) ??
        interpCalibRef.current ??
        calibrationRef.current
      const src = sourceDimsRef.current
      let pointsField: [number, number][] | undefined
      if (draft && calib && src && src.width > 0 && src.height > 0) {
        const homography = calib.homography as unknown as Homography
        const pts: [number, number][] = []
        let ok = true
        for (const p of draft.points) {
          const m = normToFieldM(p, homography, src)
          if (!m) {
            ok = false
            break
          }
          pts.push(m)
        }
        if (ok) pointsField = pts
      }
      // Zone drawn while paused joins/creates the freeze-frame hold there.
      useVfxStore.getState().commitZone(pointsField, holdAtMsIfPaused())
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [selectedTool, calibrationRef, holdAtMsIfPaused])

  // Ring-chain modes: Enter commits the chain — linked rings (≥2 nodes) or a
  // filled formation area (≥3). Esc handling is unified in the tool-Esc effect
  // below. Drawing while paused attaches it to the freeze-frame hold, like a
  // zone.
  useEffect(() => {
    if (selectedTool !== 'linkedRings' && selectedTool !== 'formationArea') {
      return
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      e.preventDefault()
      const store = useVfxStore.getState()
      const holdAtMs = holdAtMsIfPaused()
      if (selectedTool === 'formationArea') store.commitFormationArea(holdAtMs)
      else store.commitLinkedRings(holdAtMs)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [selectedTool, holdAtMsIfPaused])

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
      } else if (
        (selectedTool === 'linkedRings' ||
          selectedTool === 'formationArea' ||
          selectedTool === 'visionCone') &&
        state.linkedRingsDraft &&
        state.linkedRingsDraft.nodes.length > 0
      ) {
        state.cancelLinkedRings()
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
      // Space during a freeze-frame hold stops there: cancel the pending
      // auto-resume and leave the video paused for editing; the next space
      // resumes playback as usual.
      if (holdPlaybackRef.current) {
        cancelHoldPlayback()
        return
      }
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
  }, [selectedClip, cancelHoldPlayback])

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
    if (selectedTool === 'movePlayer' && movePlayerDraftRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId)
      } catch {
        // pointer may already have been released outside the canvas
      }
      const effect = {
        ...movePlayerDraftRef.current,
        target: toNormalized(e),
      }
      movePlayerDraftRef.current = null
      overlayHandleRef.current?.tickOnce()
      if (
        Math.hypot(
          effect.target[0] - effect.source[0],
          effect.target[1] - effect.source[1]
        ) <= 0.01
      ) {
        return
      }
      useVfxStore.getState().addEffect(effect, { holdAtMs: holdAtMsIfPaused() })
      return
    }
    if (endpointDragRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId)
      } catch {
        // ignore — pointer may already be released
      }
      // Re-grass-lock a terrain line after an endpoint edit: recapture both
      // endpoints' pitch-metre positions from their new screen points so it
      // keeps hugging the grass on future camera pans.
      const drag = endpointDragRef.current
      const eff = useVfxStore
        .getState()
        .effects.find(x => x.id === drag.effectId)
      if (eff && eff.kind === 'terrainLine') {
        const calib = computeFrameCalibration()
        const src = sourceDimsRef.current
        if (calib && src && src.width > 0 && src.height > 0) {
          const h = calib.homography as unknown as Homography
          const aField = normToFieldM(eff.a, h, src) ?? undefined
          const bField = normToFieldM(eff.b, h, src) ?? undefined
          if (aField && bField) {
            useVfxStore
              .getState()
              .updateEffect<'terrainLine'>(eff.id, { aField, bField })
          }
        }
      }
      endpointDragRef.current = null
      useVfxStore.getState().commitGesture()
      return
    }
    if (arcHeightDragRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId)
      } catch {
        // ignore — pointer may already be released
      }
      arcHeightDragRef.current = null
      useVfxStore.getState().commitGesture()
      return
    }
    if (moveDragRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId)
      } catch {
        // ignore — pointer may already be released
      }
      moveDragRef.current = null
      useVfxStore.getState().commitGesture()
      return
    }
    if (selectedTool === 'freeForm' && freeFormDraftRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId)
      } catch {
        // Pointer capture may already be gone after leaving the canvas/window.
      }
      const points = freeFormDraftRef.current
      const end = toNormalized(e)
      const last = points[points.length - 1]
      if (last && (end[0] !== last[0] || end[1] !== last[1])) points.push(end)
      freeFormDraftRef.current = null
      overlayHandleRef.current?.tickOnce()

      let pathLength = 0
      for (let i = 1; i < points.length; i++) {
        const previous = points[i - 1]
        const current = points[i]
        if (previous && current) {
          pathLength += Math.hypot(
            current[0] - previous[0],
            current[1] - previous[1]
          )
        }
      }
      if (points.length < 2 || pathLength <= 0.005) return

      const { defaults } = useVfxStore.getState()
      useVfxStore.getState().addEffect(
        {
          id: crypto.randomUUID(),
          kind: 'freeForm',
          points: [...points],
          color: colorWithAlpha(defaults.freeForm.color, 0.95),
          width: defaults.freeForm.width,
        },
        { holdAtMs: holdAtMsIfPaused() }
      )
      return
    }
    if (
      selectedTool !== 'arrow' &&
      selectedTool !== 'arc3d' &&
      selectedTool !== 'terrainLine'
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
    // Drawing while paused embeds the effect in a freeze-frame hold at the
    // paused frame (created or joined by the store).
    const holdOpts = { holdAtMs: holdAtMsIfPaused() }
    if (committingTool === 'arrow') {
      useVfxStore
        .getState()
        .addEffect(
          makeArrowFromPreview({ kind: 'arrow', start, end }),
          holdOpts
        )
      return
    }
    if (committingTool === 'arc3d') {
      const { defaults } = useVfxStore.getState()
      const lob = defaults.lob
      useVfxStore.getState().addEffect(
        {
          id: crypto.randomUUID(),
          kind: 'arc3d',
          start,
          end,
          color: colorWithAlpha(lob.color, 0.95),
          arcHeightM: defaults.arc3d.arcHeightM,
          // Lob remembers its own width preset (mapped to pitch metres) + dash.
          shaftWidthM: widthToShaftM(lob.width),
          dashed: lob.dashed,
          ...(lob.shine ? { shine: lob.shine } : {}),
          ...(lob.showDistance ? { showDistance: true } : {}),
        },
        holdOpts
      )
      return
    }
    if (committingTool === 'terrainLine') {
      const { defaults } = useVfxStore.getState()
      // Grass-lock the endpoints in pitch metres (when calibrated) so the line
      // stays on the same grass through a camera pan.
      const calib = computeFrameCalibration()
      const src = sourceDimsRef.current
      let aField: [number, number] | undefined
      let bField: [number, number] | undefined
      if (calib && src && src.width > 0 && src.height > 0) {
        const homography = calib.homography as unknown as Homography
        aField = normToFieldM(start, homography, src) ?? undefined
        bField = normToFieldM(end, homography, src) ?? undefined
      }
      useVfxStore.getState().addEffect(
        {
          id: crypto.randomUUID(),
          kind: 'terrainLine',
          a: start,
          b: end,
          ...(aField && bField ? { aField, bField } : {}),
          color: defaults.terrainLine.color,
          width: defaults.terrainLine.width,
        },
        holdOpts
      )
      return
    }
  }

  const handlePointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const hadEffectGesture =
      endpointDragRef.current != null ||
      arcHeightDragRef.current != null ||
      moveDragRef.current != null
    endpointDragRef.current = null
    arcHeightDragRef.current = null
    moveDragRef.current = null
    calibDragRef.current = null
    movePlayerDraftRef.current = null
    freeFormDraftRef.current = null
    arrowDragRef.current = null
    useVfxStore.getState().setPreview(null)
    if (hadEffectGesture) useVfxStore.getState().cancelGesture()
    e.currentTarget.style.cursor = ''
    overlayHandleRef.current?.tickOnce()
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
      useVfxStore.getState().addEffect(
        {
          id: crypto.randomUUID(),
          kind: 'text',
          pos: pendingText.pos,
          text: trimmed,
          color: defaults.text.color,
          fontSize: defaults.text.fontSize,
        },
        { holdAtMs: holdAtMsIfPaused() }
      )
    }
    setPendingText(null)
  }

  // The bounded native-session orchestration lives in export/, while this
  // painter adapter stays inline: it closes over canvas/calibration refs that
  // the React Compiler forbids passing through a custom hook.
  const handleExportBurnIn = async () => {
    if (!selectedClip || !projectDir || isExportingBurnIn) return
    // Persisted detection windows are the export source of truth. Exporting
    // while the selected clip's tracking job is still writing them would make
    // the snapshot depend on timing and can silently omit followed effects.
    if (aiTrackingRunning) {
      toast.info(t('telestration.vfx.trackProcessing'))
      return
    }
    const video = overlayHandleRef.current?.video
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) {
      toast.error(t('telestration.export.metadataMissing'))
      return
    }
    if (video.videoWidth <= 0 || video.videoHeight <= 0) {
      toast.error(t('telestration.export.metadataMissing'))
      return
    }
    const liveVfx = useVfxStore.getState()
    const exportModel = createVfxExportModelSnapshot(
      liveVfx.effects,
      liveVfx.holds
    )

    const savePath = await save({
      defaultPath: burnInDefaultOutputName(selectedClip.name),
      filters: [{ name: 'MP4 Video', extensions: ['mp4'] }],
    })
    if (!savePath) return

    setIsExportingBurnIn(true)
    setBurnInProgress(0)
    const exportId = crypto.randomUUID()
    exportIdRef.current = exportId
    exportProgressRef.current = { render: 0, native: 0 }
    const abortController = new AbortController()
    exportAbortRef.current = abortController
    const quality = burnInQuality
    const { fps } = BURN_IN_QUALITY_SETTINGS[quality]

    // Freeze-frame holds stretch the export onto the presentation timeline:
    // the overlay sequence covers presentation duration and maps each frame
    // back to its source time (frozen inside holds), while the Rust side
    // rebuilds the video track from the same hold list. No holds → both
    // collapse to the legacy 1:1 pipeline.
    const exportEffects = exportModel.effects
    const exportShowBoxes = drawStateRef.current.showBoxes
    const exportShowFieldLines = drawStateRef.current.showFieldLines
    const exportDimensions = sourceDimsRef.current ?? {
      width: video.videoWidth,
      height: video.videoHeight,
    }
    // The ORIGINAL clip's duration, probed server-side. `video.duration` is the
    // proxy's — a re-encode whose container duration can differ by a few frames
    // — while the Rust side builds the plan against the original, so a short
    // proxy made `overlay=shortest=1` cut the tail off the exported file.
    const sourceDurationSec =
      proxySourceDurationMs != null
        ? proxySourceDurationMs / 1000
        : video.duration
    // Bound the hold set by the clip length ONCE, here: a stale row left behind
    // by a re-trim must not stretch the export or shift the mapping, and every
    // consumer downstream (the timeline, presToSource, the Rust segment plan,
    // the entrance schedules) has to see the same set.
    const clipHolds = normalizeHolds(
      exportModel.holds,
      sourceDurationSec * 1000
    )
    const presentationSec =
      presentationDurationMs(sourceDurationSec * 1000, clipHolds) / 1000
    let exportCalibrationSeries: readonly CalibrationTrackSample[] =
      structuredClone(trackSeriesRef.current ?? [])
    const exportFallbackCalibration = calibrationRef.current
      ? structuredClone(calibrationRef.current)
      : null
    let settleExport!: () => void
    const exportSettled = new Promise<void>(resolve => {
      settleExport = resolve
    })
    exportSettledRef.current = exportSettled
    // Opens the file with the first picture asked of it.
    const sourceFrames = new BurnInSourceFrameController({
      inputPath: selectedClip.path,
      frameIndex: frameIndexRef.current,
      signal: abortController.signal,
    })
    try {
      if (projectId && selectedVideoId) {
        const calibrationResult = await commands.calibrationTrackSeries(
          projectId,
          selectedVideoId
        )
        if (calibrationResult.status !== 'ok') {
          throw new Error(JSON.stringify(calibrationResult.error))
        }
        exportCalibrationSeries = structuredClone(calibrationResult.data)
      }
      await primePlayerCutouts(
        exportEffects.filter(
          (effect): effect is MovePlayerEffect => effect.kind === 'movePlayer'
        ),
        abortController.signal
      )
      await runBurnInExport({
        request: {
          inputPath: selectedClip.path,
          outputPath: savePath,
          fps,
          durationSec: sourceDurationSec,
          quality,
          exportId,
          holds: clipHolds.map(h => ({
            sourceMs: h.sourceMs,
            holdDurationMs: h.holdDurationMs,
          })),
        },
        presentationDurationSec: presentationSec,
        width: exportDimensions.width,
        height: exportDimensions.height,
        signal: abortController.signal,
        drawFrame: async (ctx, presSec, dims) => {
          // Same clip-end bound as presentationDurationMs above, so the overlay
          // sequence length and this mapping agree on which holds count.
          const point = presToSource(
            presSec * 1000,
            clipHolds,
            sourceDurationSec * 1000
          )
          await prepareFrameAt(point.sourceMs / 1000)
          const visible = exportEffects.filter(effect =>
            isEffectVisibleInPresentation(effect, point.sourceMs, point.holdId)
          )
          if (visible.some(effect => effect.kind === 'playerPlate')) {
            await preparePlayerMatchAt(point.sourceMs / 1000)
          }
          const picture = pictureUse(
            visible,
            drawStateRef.current.getFrameAt(point.sourceMs / 1000)
              ?.detections ?? []
          )
          let sourceFrame: DrawSourceFrame | null = null
          if (picture === 'copied') {
            sourceFrame = await sourceFrames.frameAt(point.sourceMs)
          } else if (picture === 'outlined') {
            sourceFrame = await sourceFrames.frameIfAvailable(point.sourceMs)
          }
          drawFrame(ctx, point.sourceMs / 1000, dims, {
            activeHoldId: point.holdId,
            animationMs: presSec * 1000,
            sourceFrame,
            effects: exportEffects,
            holds: clipHolds,
            showBoxes: exportShowBoxes,
            showFieldLines: exportShowFieldLines,
            calibrationSeries: exportCalibrationSeries,
            fallbackCalibration: exportFallbackCalibration,
            sourceVideoSize: exportDimensions,
          })
        },
        onRenderProgress: progress => {
          exportProgressRef.current.render = progress
          const current = exportProgressRef.current
          setBurnInProgress(current.render * 0.4 + current.native * 0.6)
        },
      })
      setBurnInProgress(100)
      toast.success(t('telestration.export.completed'))
    } catch (err) {
      logger.error('[telestration] burn-in export failed', { error: err })
      toast.error(t('telestration.export.failed'), {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      sourceFrames.dispose()
      if (exportAbortRef.current === abortController) {
        exportAbortRef.current = null
      }
      exportIdRef.current = null
      setIsExportingBurnIn(false)
      settleExport()
      if (exportSettledRef.current === exportSettled) {
        exportSettledRef.current = null
      }
    }
  }

  // ── Selected-effect floating action bar ────────────────────────────────
  const selectedEffect = selectedEffectId
    ? (effects.find(e => e.id === selectedEffectId) ?? null)
    : null
  // Show the bar for a live selection, but not while calibrating (the canvas is
  // busy with handles) or mid-draw of a new shape.
  const showEffectToolbar =
    Boolean(selectedEffect) &&
    !calibActive &&
    !preview &&
    hiddenSelectionId !== selectedEffectId
  const showTrackHint =
    trackPickHint &&
    !!selectedEffect &&
    selectedEffect.kind !== 'timer' &&
    !isDynamicEffect(selectedEffect)
  // A static freeze drawing can have its display duration edited from the bar —
  // this is its freeze hold's length (replaces the old timeline hold block).
  const selectedHold =
    selectedEffect && selectedEffect.holdId && !isDynamicEffect(selectedEffect)
      ? (holds.find(h => h.id === selectedEffect.holdId) ?? null)
      : null

  const handleSetSelectedEnter = (enter: EnterSpec) => {
    if (!selectedEffectId) return
    useVfxStore.getState().updateEffect(selectedEffectId, { enter })
    // Re-run the entrance from the top so the change is visible immediately —
    // while paused for authoring the presentation clock is frozen, so nothing
    // else would restart it.
    handleReplaySelectedEnter()
  }

  // Drop the effect's visibility clock: the next drawn frame restarts it, and
  // the paused rAF loop is woken explicitly because it is off while paused.
  const handleReplaySelectedEnter = () => {
    if (!selectedEffectId) return
    revealStartRef.current.delete(selectedEffectId)
    prevRevealVisibleRef.current.delete(selectedEffectId)
    overlayHandleRef.current?.tickOnce()
  }

  const handleConfirmSelected = () => {
    setTrackPickHint(false)
    setFollowPreparation(null)
    followRequestRef.current += 1
    const store = useVfxStore.getState()
    store.setTool('select')
    // Confirmation completes this operation. Clearing selection immediately
    // removes its floating action row and authoring-only foot-lock dots.
    store.selectEffect(null)
  }
  const handleDeleteSelected = () => {
    if (!selectedEffectId) return
    setTrackPickHint(false)
    setFollowPreparation(null)
    followRequestRef.current += 1
    useVfxStore.getState().removeEffect(selectedEffectId)
    useVfxStore.getState().selectEffect(null)
  }
  // Ensure tracks exist, showing the AI job's progress, then arm a one-shot
  // player pick. Pressing the button on an already-bound effect unbinds it.
  const handleTrackSelected = () => {
    if (!selectedEffectId || !selectedEffect) return
    if (selectedEffect.kind === 'manMark') {
      const video = overlayHandleRef.current?.video
      if (!video) return
      const sourceMs = Math.max(0, video.currentTime * 1000)
      const frame = drawStateRef.current.getFrameAt(video.currentTime)
      const feetAt = (trackId: number): Vec2Norm | undefined => {
        const exact = getTrackAnchorAt(video.currentTime, trackId)?.feet
        if (exact) return exact
        const detection = frame?.detections.find(
          candidate => candidate.trackId === trackId
        )
        return detection ? detectionFeet(detection) : undefined
      }
      const defenderCenter = feetAt(selectedEffect.defenderTrackId)
      const attackerCenter = feetAt(selectedEffect.attackerTrackId)

      if (isDynamicEffect(selectedEffect)) {
        if (!defenderCenter || !attackerCenter) {
          toast.info(t('telestration.vfx.trackNeedsPlayer'))
          return
        }
        video.pause()
        // The static snapshot joins a freeze hold, so it needs the displayed
        // frame's PTS (or that frame's existing hold), like every other
        // draw-while-paused commit — raw `currentTime` can sit inside the frame
        // and export would then freeze a different one.
        useVfxStore
          .getState()
          .setManMarkTracking(
            selectedEffect.id,
            false,
            { defenderCenter, attackerCenter },
            holdSourceMsForDisplayedFrame(
              useVfxStore.getState().holds,
              frameIndexRef.current,
              sourceMs
            )
          )
      } else {
        useVfxStore.getState().setManMarkTracking(
          selectedEffect.id,
          true,
          {
            defenderCenter: selectedEffect.defenderCenter,
            attackerCenter: selectedEffect.attackerCenter,
          },
          sourceMs
        )
        void video.play()
      }
      setTrackPickHint(false)
      overlayHandleRef.current?.tickOnce()
      return
    }
    if (selectedEffect.kind === 'timer') {
      const sourceMs = Math.max(
        0,
        (overlayHandleRef.current?.video?.currentTime ?? 0) * 1000
      )
      useVfxStore.getState().updateEffect<'timer'>(selectedEffect.id, {
        segments: toggleTimerAt(selectedEffect, sourceMs),
      })
      setTrackPickHint(false)
      overlayHandleRef.current?.tickOnce()
      return
    }
    if (selectedEffect.kind === 'zone') {
      if (isDynamicEffect(selectedEffect)) {
        const video = overlayHandleRef.current?.video
        const detections = drawStateRef.current.getFrameAt(
          video?.currentTime ?? 0
        )?.detections
        applyZoneFollow(
          selectedEffect,
          detections,
          false,
          currentSourceMs(),
          trackId => getTrackAnchorAt(video?.currentTime ?? 0, trackId)
        )
        setTrackPickHint(false)
        setFollowPreparation(null)
        overlayHandleRef.current?.tickOnce()
        return
      }
      // A static Zone follows the same preparation path as Formation Area,
      // then every vertex binds independently.
    } else if (isChainEffect(selectedEffect)) {
      // A chain is dynamic as soon as one node is pinned, so the toggle's "off"
      // state releases every node at once.
      if (isDynamicEffect(selectedEffect)) {
        const detections = drawStateRef.current.getFrameAt(
          overlayHandleRef.current?.video?.currentTime ?? 0
        )?.detections
        applyChainFollow(selectedEffect, detections, false, currentSourceMs())
        setTrackPickHint(false)
        setFollowPreparation(null)
        overlayHandleRef.current?.tickOnce()
        return
      }
      // Otherwise fall through to the shared AI-tracking preparation below,
      // which pins the nodes once tracks exist.
    } else if (!isTrackableEffect(selectedEffect)) {
      return
    }
    if (selectedEffect.trackId !== undefined) {
      useVfxStore
        .getState()
        .updateEffect(selectedEffect.id, { trackId: undefined })
      setTrackPickHint(false)
      setFollowPreparation(null)
      overlayHandleRef.current?.tickOnce()
      return
    }
    if (followPreparation) return

    const effectId = selectedEffect.id
    const requestId = ++followRequestRef.current
    setTrackPickHint(false)
    setFollowPreparation({ effectId, phase: 'checking' })
    void (async () => {
      const project = useProjectStore.getState().currentProject
      if (!project || !selectedVideoId || !selectedClip) {
        toast.error(t('telestration.vfx.trackFailed'))
        setFollowPreparation(null)
        return
      }
      try {
        const readiness = await ensureTrackingForFollow({
          projectId: project.id,
          videoId: selectedVideoId,
          videoPath: selectedClip.path,
        })
        if (followRequestRef.current !== requestId) return
        if (readiness.status === 'ready') {
          const store = useVfxStore.getState()
          const effect = store.effects.find(e => e.id === effectId)
          if (!effect) {
            setFollowPreparation(null)
            return
          }
          store.setTool('select')
          store.selectEffect(effectId)
          if (effect.kind === 'zone') {
            bindCancelRef.current?.()
            bindCancelRef.current = bindZoneWhenReady(
              effect.id,
              () =>
                drawStateRef.current.getFrameAt(
                  overlayHandleRef.current?.video?.currentTime ?? 0
                )?.detections,
              currentSourceMs(),
              bound => {
                if (bound) void overlayHandleRef.current?.video?.play()
                else toast.info(t('telestration.vfx.chainNeedsPlayers'))
                overlayHandleRef.current?.tickOnce()
              }
            )
            setFollowPreparation(null)
            return
          }
          if (isChainEffect(effect)) {
            // Pin each node to whoever stands under it; a chain drawn on empty
            // grass has nothing to follow, so say so instead of arming a pick
            // (one click can't bind a whole chain).
            bindCancelRef.current?.()
            bindCancelRef.current = bindChainWhenReady(
              effect.id,
              () =>
                drawStateRef.current.getFrameAt(
                  overlayHandleRef.current?.video?.currentTime ?? 0
                )?.detections,
              currentSourceMs(),
              bound => {
                if (bound) void overlayHandleRef.current?.video?.play()
                else toast.info(t('telestration.vfx.chainNeedsPlayers'))
                overlayHandleRef.current?.tickOnce()
              }
            )
            setFollowPreparation(null)
            return
          }
          // Auto-bind to the player under the mark + play; else arm a pick.
          const detections = drawStateRef.current.getFrameAt(
            overlayHandleRef.current?.video?.currentTime ?? 0
          )?.detections
          const boundId = followTargetUnder(effect, detections)
          if (boundId != null) {
            store.bindEffectToTrack(effectId, boundId, currentSourceMs())
            void overlayHandleRef.current?.video?.play()
          } else {
            setTrackPickHint(true)
          }
          setFollowPreparation(null)
          return
        }
        if (readiness.status === 'running' || readiness.status === 'started') {
          setFollowPreparation({ effectId, phase: 'tracking' })
          return
        }
        toast.error(t(FOLLOW_TRACKING_MESSAGE[readiness.status]))
        setFollowPreparation(null)
      } catch (error) {
        if (followRequestRef.current !== requestId) return
        toast.error(t('telestration.vfx.trackFailed'), {
          description: error instanceof Error ? error.message : String(error),
        })
        setFollowPreparation(null)
      }
    })()
  }

  // ── Combined view: ClipsList | editor | (RightPanel) ────────────────────
  return (
    <VfxVideoProvider value={videoEl}>
      <div className="flex h-full w-full flex-col bg-workspace text-foreground">
        <ResizablePanelGroup direction="horizontal" className="flex-1">
          <ResizablePanel
            defaultSize={18}
            minSize={0}
            maxSize={36}
            className="bg-workspace"
          >
            <ClipsList
              clips={clips}
              selectedPath={selectedClip?.path ?? null}
              onSelect={isExportingBurnIn ? () => undefined : setSelectedClip}
              loading={loading}
              loadError={loadError}
              projectDir={effectiveDir}
              onRefresh={isExportingBurnIn ? undefined : refresh}
              onOpenFolder={isExportingBurnIn ? undefined : openCustomDir}
              bookmarkedPaths={bookmarkedPaths}
              onToggleBookmark={toggleBookmark}
              onReorder={isExportingBurnIn ? undefined : reorderClips}
            />
          </ResizablePanel>

          <ResizableHandle withHandle className="bg-panel-raised" />

          <ResizablePanel defaultSize={82} minSize={40}>
            {selectedClip ? (
              <div className="flex h-full w-full flex-col">
                <EditorHeader
                  burnInQuality={burnInQuality}
                  onBurnInQualityChange={setBurnInQuality}
                  isExportingBurnIn={isExportingBurnIn}
                  burnInProgress={burnInProgress}
                  proxyGenerating={proxyGenerating}
                  proxyProgress={proxyProgress}
                  onExportBurnIn={() => {
                    if (isExportingBurnIn) exportAbortRef.current?.abort()
                    else void handleExportBurnIn()
                  }}
                />
                <div className="flex flex-1 overflow-hidden">
                  <div className="flex flex-1 flex-col overflow-hidden">
                    <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-black">
                      <VideoOverlay
                        ref={handleOverlayRef}
                        src={convertFileSrc(playbackPath ?? selectedClip.path)}
                        onFrame={drawFrame}
                        interactive={
                          !isExportingBurnIn &&
                          (selectedTool !== 'none' || calibActive)
                        }
                        cursorClassName={
                          selectedTool === 'select' && !calibActive
                            ? 'cursor-default'
                            : 'cursor-crosshair'
                        }
                        onPointerDown={handlePointerDown}
                        onPointerMove={handlePointerMove}
                        onPointerUp={handlePointerUp}
                        onPointerCancel={handlePointerCancel}
                        onLostPointerCapture={handlePointerCancel}
                        onClick={handleCanvasClick}
                        controls={false}
                        className="max-h-full"
                        renderOverlay={
                          showEffectToolbar && selectedEffect
                            ? dims => (
                                <EffectActionToolbar
                                  ref={effectToolbarRef}
                                  effect={selectedEffect}
                                  dims={dims}
                                  textBbox={textBboxRef.current.get(
                                    selectedEffect.id
                                  )}
                                  onConfirm={handleConfirmSelected}
                                  onTrack={handleTrackSelected}
                                  trackPending={
                                    followPreparation?.effectId ===
                                    selectedEffect.id
                                  }
                                  onDelete={handleDeleteSelected}
                                  durationMs={selectedHold?.holdDurationMs}
                                  onSetDuration={
                                    selectedHold
                                      ? ms =>
                                          useVfxStore
                                            .getState()
                                            .updateHoldDuration(
                                              selectedHold.id,
                                              ms
                                            )
                                      : undefined
                                  }
                                  enter={selectedEffect.enter}
                                  onSetEnter={handleSetSelectedEnter}
                                  holdDurationMs={selectedHold?.holdDurationMs}
                                  onReplayEnter={handleReplaySelectedEnter}
                                  onBeginGesture={() =>
                                    useVfxStore.getState().beginGesture()
                                  }
                                  onCommitGesture={() =>
                                    useVfxStore.getState().commitGesture()
                                  }
                                  onCancelGesture={() =>
                                    useVfxStore.getState().cancelGesture()
                                  }
                                />
                              )
                            : undefined
                        }
                      />
                      {shouldShowFinishAuthoringHint(
                        selectedTool,
                        zoneDraft?.points.length ?? 0,
                        linkedRingsDraft?.nodes.length ?? 0,
                        manMarkPendingDefenderId !== null
                      ) && (
                        <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 rounded bg-media-overlay px-3 py-1 text-xs text-media-overlay-foreground shadow">
                          {t('telestration.vfx.finishMultiPoint')}
                        </div>
                      )}
                      {showTrackHint && (
                        <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 rounded bg-sky-900/85 px-3 py-1 text-xs text-sky-100 shadow">
                          {t('telestration.vfx.trackHint')}
                        </div>
                      )}
                      {followPreparation && (
                        <div className="pointer-events-none absolute top-4 left-1/2 z-40 w-64 -translate-x-1/2 rounded-md border border-sky-500/30 bg-sky-950/95 px-3 py-2 text-xs text-sky-100 shadow-lg">
                          <div className="flex items-center justify-between gap-3">
                            <span className="flex items-center gap-1.5">
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              {t(
                                followPreparation.phase === 'checking'
                                  ? 'telestration.vfx.trackPreparing'
                                  : 'telestration.vfx.trackProcessing'
                              )}
                            </span>
                            <span className="font-mono tabular-nums">
                              {followPreparation.phase === 'checking'
                                ? '0%'
                                : `${Math.round(aiTrackingProgress)}%`}
                            </span>
                          </div>
                          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-sky-950">
                            <div
                              className="h-full bg-sky-400 transition-[width]"
                              style={{
                                width: `${
                                  followPreparation.phase === 'checking'
                                    ? 2
                                    : Math.max(2, aiTrackingProgress)
                                }%`,
                              }}
                            />
                          </div>
                          {followPreparation.phase === 'tracking' &&
                            aiTrackingTotalFrames > 0 && (
                              <div className="mt-1 text-[10px] text-sky-300/80">
                                {aiTrackingCurrentFrame.toLocaleString()} /{' '}
                                {aiTrackingTotalFrames.toLocaleString()}{' '}
                                {t('telestration.panel.ai.frames')}
                              </div>
                            )}
                        </div>
                      )}
                      {selectedTool === 'movePlayer' && (
                        <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 rounded bg-red-950/85 px-3 py-1 text-xs text-red-100 shadow">
                          {t('telestration.vfx.movePlayerHint')}
                        </div>
                      )}
                    </div>
                    <VideoPlaybackBar video={videoEl} frameIndex={frameIndex} />
                  </div>
                  <RightPanel
                    disabled={isExportingBurnIn}
                    videoPath={selectedClip.path}
                  />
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
                    className="relative flex h-px cursor-ns-resize items-center justify-center bg-panel-raised after:absolute after:top-1/2 after:left-0 after:h-2 after:w-full after:-translate-y-1/2"
                  >
                    <div className="bg-border z-10 flex h-3 w-4 items-center justify-center rounded-xs border">
                      <GripVerticalIcon className="size-2.5 rotate-90" />
                    </div>
                  </div>
                  <div className="h-[calc(100%-1px)] min-h-0">
                    <VfxTimeline
                      video={videoEl}
                      effects={effects}
                      frameIndex={frameIndex}
                      getFrameAt={getFrameAt}
                      getFieldPositions={getFieldPositions}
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
            className="rounded border border-sky-500/60 bg-panel px-2 py-1 text-sm text-foreground shadow-lg shadow-sky-950/30 outline-none focus:border-sky-400 focus:ring-1 focus:ring-sky-500/30"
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
            sourceDims={sourceVideoSize}
            onSaved={onManualCalibrationSaved}
          />
        ) : null}
      </div>
    </VfxVideoProvider>
  )
}
