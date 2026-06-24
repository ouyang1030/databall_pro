import { useCallback, useEffect, useRef, useState } from 'react'

import { logger } from '@/lib/logger'
import { commands, type FieldCalibration } from '@/lib/bindings'
import { useCalibrationStore } from '@/shared/stores/calibrationStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'

/** Frame stride passed to the sidecar; 5 ≈ 6 fps tracks at 30 fps source.
 *  Larger stride = fewer frames to run inference on = ~40% shorter
 *  tracking time vs the previous value of 3, at a cost of slightly
 *  coarser trajectories.  Still plenty for the carpet/arrow overlays. */
const AI_TRACKING_FRAME_SKIP = 5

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
 */
export async function maybeAutoStartAiTracking(opts: {
  projectId: string
  videoId: string
  videoPath: string
  /** Pre-computed overall confidence, to skip a redundant recompute. */
  confidence?: number | null
}): Promise<void> {
  const { projectId, videoId, videoPath } = opts
  // Don't double-fire: a job is already running, or the clip is already tracked.
  // (Repeated callers: every inline edit / Auto-map completion while confident.)
  if (useTrackingStore.getState().aiTracking.isRunning) return
  const tracked = await commands.hasAiTrackingForVideo(projectId, videoId)
  if (tracked.status === 'ok' && tracked.data) return

  let confidence = opts.confidence ?? null
  if (confidence == null) {
    const res = await commands.calibrationOverallConfidence(projectId, videoId)
    confidence = res.status === 'ok' ? (res.data ?? null) : null
    if (confidence != null) {
      useCalibrationStore.getState().setConfidence(confidence)
    }
  }
  if (confidence == null || confidence < AUTO_TRACK_CONFIDENCE) return

  const cal = await commands.loadCalibration(projectId, videoId, 0)
  if (cal.status !== 'ok' || !cal.data) return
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
        if (existing.status === 'ok' && existing.data) {
          calibrationRef.current = existing.data
          // Cached calibration carries no live confidence → ✓, not 100%.
          useCalibrationStore
            .getState()
            .setResolved(existing.data, 'auto', 'cached', 0)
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
