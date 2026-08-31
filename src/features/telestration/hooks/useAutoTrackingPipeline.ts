import { useCallback, useEffect, useRef, useState } from 'react'

import { logger } from '@/lib/logger'
import i18n from '@/i18n/config'
import { commands, type FieldCalibration } from '@/lib/bindings'
import { useCalibrationStore } from '@/shared/stores/calibrationStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'

/** Frame stride for the detector. Lowered 5 → 2 to favour tracking
 *  CONTINUITY over speed: detecting ~2.5× more often gives ByteTrack tighter
 *  frame-to-frame association (higher IoU between detections, less reliance on
 *  interpolation across gaps), so players stop flickering. Costs proportionally
 *  more tracking time — an accepted trade since detection accuracy matters more
 *  than throughput here. Drop to 1 if continuity is still not enough. */
const AI_TRACKING_FRAME_SKIP = 2

export type FollowTrackingReadiness =
  | { status: 'ready' }
  | { status: 'running' }
  | { status: 'started' }
  | { status: 'busy' }
  | { status: 'calibration-required' }
  | { status: 'failed' }

/**
 * Ensure the selected clip has player tracks when an analyst explicitly asks
 * an effect to follow a player. Unlike calibration-driven auto-start, this is
 * a direct user action, so an existing calibration is sufficient and the
 * operation is not gated by the auto confidence threshold.
 */
export async function ensureTrackingForFollow(opts: {
  projectId: string
  videoId: string
  videoPath: string
}): Promise<FollowTrackingReadiness> {
  const active = useTrackingStore.getState().aiTracking
  if (active.isRunning) {
    return {
      status:
        active.projectId === opts.projectId && active.videoId === opts.videoId
          ? 'running'
          : 'busy',
    }
  }

  const persisted = await commands.hasAiTrackingForVideo(
    opts.projectId,
    opts.videoId
  )
  if (persisted.status === 'error') {
    logger.error('[telestration] failed to inspect persisted AI tracking', {
      error: persisted.error,
    })
    return { status: 'failed' }
  }
  if (persisted.data) {
    return { status: 'ready' }
  }

  // AI tracking consumes a stored calibration payload by id. The initial
  // calibration lives at source time 0 even when a dense per-frame field track
  // later augments it.
  const calibration = await commands.loadCalibration(
    opts.projectId,
    opts.videoId,
    0
  )
  if (calibration.status === 'error') {
    logger.error('[telestration] failed to load tracking calibration', {
      error: calibration.error,
    })
    return { status: 'failed' }
  }
  if (!calibration.data) {
    return { status: 'calibration-required' }
  }

  const jobId = await useTrackingStore.getState().startAITracking({
    projectId: opts.projectId,
    videoId: opts.videoId,
    videoPath: opts.videoPath,
    calibrationId: calibration.data.id,
    frameSkip: AI_TRACKING_FRAME_SKIP,
  })
  return jobId ? { status: 'started' } : { status: 'failed' }
}

/** Overall calibration confidence (0..1) at/above which AI tracking
 *  auto-starts. By this point the dense Auto map (+ any manual corrections) is
 *  good enough that the per-frame ROI tracks the moving camera, so the player
 *  tracks come out clean. */
const AUTO_TRACK_CONFIDENCE = 0.9

/**
 * Start AI tracking for a clip IFF its calibration is good enough and it isn't
 * already tracked. This is the single trigger now that clip-entry no longer
 * auto-tracks: it's called after the Auto map pass completes and after each
 * manual correction. The recomputed overall confidence is mirrored into the
 * store pill whether or not it clears the bar.
 *
 * `force` bypasses the "already tracked" short-circuit: a fresh Auto map means
 * the calibration was just (re)computed, so any existing tracks are stale and
 * must be refreshed with the new per-frame homography. `start_ai_tracking`
 * clears the prior `ai-*` rows on its first batch, so a forced run replaces
 * rather than duplicates. A plain clip re-open still passes `force` unset and
 * keeps its persisted tracks.
 */
export async function maybeAutoStartAiTracking(opts: {
  projectId: string
  videoId: string
  videoPath: string
  /** Pre-computed overall confidence, to skip a redundant recompute. */
  confidence?: number | null
  /** Re-track even if the clip already has persisted tracks (Auto map redone). */
  force?: boolean
}): Promise<void> {
  const { projectId, videoId, videoPath, force } = opts
  // Don't double-fire: a job is already running, or the clip is already tracked.
  // (Repeated callers: every inline edit / Auto-map completion while confident.)
  if (useTrackingStore.getState().aiTracking.isRunning) return
  if (!force) {
    const tracked = await commands.hasAiTrackingForVideo(projectId, videoId)
    if (tracked.status === 'error') {
      throw new Error(tracked.error.message)
    }
    if (tracked.data) return
  }

  let confidence = opts.confidence ?? null
  if (confidence == null) {
    const res = await commands.calibrationOverallConfidence(projectId, videoId)
    if (res.status === 'error') {
      throw new Error(res.error.message)
    }
    confidence = res.data
    if (confidence != null) {
      useCalibrationStore.getState().setConfidence(confidence)
    }
  }
  if (confidence == null || confidence < AUTO_TRACK_CONFIDENCE) return

  // Require the dense per-frame field track for a moving-camera clip. Tracking
  // projects every detection to field meters for association; on a moving
  // camera that projection is only accurate when the dense "Auto map" pass has
  // populated per-frame calibration rows. Auto-starting on sparse interpolated
  // keyframes reintroduces the moving-camera jitter this pipeline exists to
  // avoid — so skip and surface "run Auto map first". A static single-keyframe
  // clip needs no dense track and proceeds unchanged.
  const hasDense = await commands.hasFieldTrackForVideo(projectId, videoId)
  if (hasDense.status === 'error') {
    throw new Error(hasDense.error.message)
  }
  if (!hasDense.data) {
    const keyframes = await commands.listCalibrationKeyframes(
      projectId,
      videoId
    )
    if (keyframes.status === 'error') {
      throw new Error(keyframes.error.message)
    }
    const movingCamera = keyframes.data.length >= 2
    if (movingCamera) {
      logger.warn(
        '[telestration] skipping AI tracking: moving-camera clip has no dense field track',
        { videoId }
      )
      useTrackingStore.getState().setAITrackingNotice(
        i18n.t('aiTracking.needsFieldTrack', {
          defaultValue: 'Run Auto map first to track this moving-camera clip.',
        })
      )
      return
    }
  }

  const cal = await commands.loadCalibration(projectId, videoId, 0)
  if (cal.status === 'error') {
    throw new Error(cal.error.message)
  }
  if (!cal.data) return
  await useTrackingStore.getState().startAITracking({
    projectId,
    videoId,
    videoPath,
    calibrationId: cal.data.id,
    frameSkip: AI_TRACKING_FRAME_SKIP,
  })
}

export interface UseAutoTrackingPipeline {
  /** Stable ref to the latest loaded calibration.  The per-frame draw
   *  loop reads from this — using a ref keeps `drawFrame` referentially
   *  stable across re-renders. */
  calibrationRef: React.MutableRefObject<FieldCalibration | null>
  /** Most-recent error message, if any.  Stays populated until the
   *  next clip switch or a successful pipeline run. */
  errorMessage: string | null
  /** True when the auto pipeline gave up and the manual dialog should
   *  be presented.  Callers wire this to a `<NPointCalibrationDialog open>`. */
  awaitingManualCalibration: boolean
  /** Acknowledge / dismiss the manual-calibration request (e.g. when
   *  the dialog closes, regardless of save outcome). */
  setAwaitingManualCalibration: (open: boolean) => void
  /** Resume the pipeline after a manual calibration save —
   *  TelestrationPanel calls this from the NPointCalibrationDialog's
   *  onSaved.  Idempotent. */
  resumeWithCalibration: (calibration: FieldCalibration) => void
}

interface Options {
  projectId: string | null
  /** Filesystem path passed straight through to Tauri commands. */
  videoPath: string | null
  /** File-system "name" — used as `video_id` in the DuckDB schema. */
  videoId: string | null
}

/**
 * Hook owning the "invisible" auto-tracking pipeline:
 *
 *   selectedClip
 *     ↓
 *   try loadCalibration(projectId, videoId, 0)
 *     ↓ none
 *   try autoCalibrateField(videoPath)   (OpenCV)
 *     ↓ fails | low confidence
 *   open manual calibration dialog
 *     ↓ save
 *   resumeWithCalibration(...)
 *     ↓
 *   startAITracking({ projectId, videoId, calibrationId, frameSkip })
 *
 * Lives in its own file because TelestrationPanel was burying six
 * states (projectId, selectedClip, inflight ref, calibration ref,
 * status, error) and three async branch points in a single useEffect
 * — that block was the densest hotspot of the panel's hook-budget
 * problem.
 */
export function useAutoTrackingPipeline({
  projectId,
  videoPath,
  videoId,
}: Options): UseAutoTrackingPipeline {
  // Calibration lives in a ref so the canvas rAF loop can read it
  // without bus-stop subscriptions.  The two reactive bits (manual
  // dialog flag, error message) are the only things callers need to
  // re-render on, so they stay as state.
  const calibrationRef = useRef<FieldCalibration | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [awaitingManualCalibration, setAwaitingManualCalibration] =
    useState(false)

  // Guard against the same clip kicking off the pipeline twice when the
  // panel re-renders for unrelated reasons.
  const inflightVideoRef = useRef<string | null>(null)

  useEffect(() => {
    if (!projectId || !videoPath || !videoId) return
    if (inflightVideoRef.current === videoId) return
    inflightVideoRef.current = videoId

    // A stale calibration from the previous clip would silently
    // mis-project any 3D carpet arrows drawn before the new load
    // completes — wipe via ref (no setState, no extra render) so the
    // next draw frame sees the cleared state immediately.
    calibrationRef.current = null

    // Mirror the lifecycle into the visible CalibrationStore so the
    // RightPanel's Calibration section can show progress / status / errors.
    const calibStore = useCalibrationStore.getState()
    calibStore.beginClip(videoId)

    let cancelled = false
    void (async () => {
      try {
        // Surface any persisted calibration so the panel shows ✓ / the saved
        // overlay on a clip the user re-opens. AI tracking is intentionally
        // NOT auto-started on clip entry — it fires later, once the
        // calibration's overall confidence crosses AUTO_TRACK_CONFIDENCE (after
        // Auto map / manual refinement) via `maybeAutoStartAiTracking`
        // (RightPanel's Auto-map-complete handler + resumeWithCalibration).
        const existing = await commands.loadCalibration(projectId, videoId, 0)
        if (cancelled) return
        if (existing.status === 'error') {
          throw new Error(existing.error.message)
        }
        if (existing.data) {
          calibrationRef.current = existing.data
          // Cached calibration carries no live confidence → ✓, not 100%.
          //
          // Only fill in when nothing better is known. The load above is not
          // cancelled by a running Auto map, so it can resolve *after* that
          // pass has written a real per-frame confidence — and because this
          // stamp sets `method: 'cached'`, which the panel reads as "already
          // tracked", it would both zero the confidence and hide the
          // "Auto map complete (… %)" line. `beginClip` leaves the status at
          // `idle`, so anything else means a live result exists or is in
          // flight, and the cached fallback is not wanted.
          const store = useCalibrationStore.getState()
          if (store.videoId === videoId && store.status === 'idle') {
            store.setResolved(existing.data, 'auto', 'cached', 0)
          }
        }
      } catch (err) {
        if (cancelled) return
        const message = err instanceof Error ? err.message : String(err)
        logger.warn('[telestration] calibration load failed', {
          error: message,
        })
      }
    })()

    return () => {
      cancelled = true
      inflightVideoRef.current = null
    }
  }, [projectId, videoPath, videoId])

  // After a manual calibration save, re-evaluate the overall confidence and
  // start tracking only if it now clears the bar (decoupled from clip entry).
  const resumeWithCalibration = useCallback(
    (cal: FieldCalibration) => {
      if (!projectId || !videoPath || !videoId) return
      calibrationRef.current = cal
      setAwaitingManualCalibration(false)
      setErrorMessage(null)
      useCalibrationStore.getState().setResolved(cal, 'manual')
      void maybeAutoStartAiTracking({ projectId, videoId, videoPath }).catch(
        (err: unknown) => {
          const message = err instanceof Error ? err.message : String(err)
          logger.warn('[telestration] manual-resume tracking failed', {
            error: message,
          })
          setErrorMessage(message)
        }
      )
    },
    [projectId, videoPath, videoId]
  )

  return {
    calibrationRef,
    errorMessage,
    awaitingManualCalibration,
    setAwaitingManualCalibration,
    resumeWithCalibration,
  }
}
