import { useCallback, useEffect, useRef, useState } from 'react'

import { logger } from '@/lib/logger'
import i18n from '@/i18n/config'
import {
  commands,
  type AppError,
  type FieldCalibration,
  type Result,
} from '@/lib/bindings'
import { useCalibrationStore } from '@/shared/stores/calibrationStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'

/** Frame stride for the detector. Lowered 5 → 2 to favour tracking
 *  CONTINUITY over speed: detecting ~2.5× more often gives ByteTrack tighter
 *  frame-to-frame association (higher IoU between detections, less reliance on
 *  interpolation across gaps), so players stop flickering. Costs proportionally
 *  more tracking time — an accepted trade since detection accuracy matters more
 *  than throughput here. Drop to 1 if continuity is still not enough. */
const AI_TRACKING_FRAME_SKIP = 2

/** Overall field-detection confidence (0..1) at/above which player detection
 *  starts on its own. By this point the dense Auto map (+ any manual
 *  corrections) is good enough that the per-frame ROI tracks the moving camera,
 *  so the player tracks come out clean. Below it the analyst can still start
 *  player detection by hand (`startTrackingManually`). */
export const AUTO_TRACK_CONFIDENCE = 0.9

/**
 * Where a clip stands on the field-detection → player-detection handoff. Every
 * entry point decides from this one evaluation: the automatic triggers start
 * on `ready`; the manual button and a follow effect — explicit user requests —
 * start on `ready | below-threshold`; nothing starts on `needs-field-track`.
 */
export type TrackingGate =
  | { state: 'running'; sameClip: boolean }
  | { state: 'already-tracked' }
  | { state: 'no-calibration' }
  | { state: 'needs-field-track'; confidence: number | null }
  | { state: 'below-threshold'; confidence: number; calibrationId: string }
  | { state: 'ready'; confidence: number; calibrationId: string }

function unwrap<T>(result: Result<T, AppError>): T {
  if (result.status === 'error') throw new Error(result.error.message)
  return result.data
}

/**
 * Evaluate the gate for one clip. Throws on any IPC failure, so a database
 * error is never mistaken for "no tracks" or "no calibration".
 *
 * The dense-track check runs before the threshold check, so
 * `below-threshold` is only ever reported when a manual start would actually
 * be allowed.
 */
export async function evaluateTrackingGate(opts: {
  projectId: string
  videoId: string
  /** Fresh overall confidence, to skip a redundant recompute. */
  confidence?: number | null
  /** Evaluate as if the clip had no tracks (Auto map just redone). */
  ignoreExistingTracks?: boolean
}): Promise<TrackingGate> {
  const { projectId, videoId } = opts
  const active = useTrackingStore.getState().aiTracking
  if (active.isRunning) {
    return {
      state: 'running',
      sameClip: active.projectId === projectId && active.videoId === videoId,
    }
  }
  if (!opts.ignoreExistingTracks) {
    if (unwrap(await commands.hasAiTrackingForVideo(projectId, videoId))) {
      return { state: 'already-tracked' }
    }
  }

  // AI tracking consumes a stored calibration payload by id. The initial
  // calibration lives at source time 0 even when a dense per-frame field track
  // later augments it.
  const calibration = unwrap(
    await commands.loadCalibration(projectId, videoId, 0)
  )
  if (!calibration) return { state: 'no-calibration' }

  // Always recompute unless the caller just did: a re-opened clip's store
  // holds the cached stamp's 0, not the real number.
  const confidence =
    opts.confidence ??
    unwrap(await commands.calibrationOverallConfidence(projectId, videoId))

  // Require the dense per-frame field track for a moving-camera clip. Tracking
  // projects every detection to field meters for association; on a moving
  // camera that projection is only accurate when the dense "Auto map" pass has
  // populated per-frame calibration rows. Tracking on sparse interpolated
  // keyframes reintroduces the moving-camera jitter this pipeline exists to
  // avoid, and no override can fix that — running Auto map can. A static
  // single-keyframe clip needs no dense track and proceeds unchanged.
  if (!unwrap(await commands.hasFieldTrackForVideo(projectId, videoId))) {
    const keyframes = unwrap(
      await commands.listCalibrationKeyframes(projectId, videoId)
    )
    if (keyframes.length >= 2) {
      return { state: 'needs-field-track', confidence }
    }
  }

  // A calibration always has rows, so a null confidence is not expected here;
  // treat it as unverified rather than as confident.
  if (confidence == null || confidence < AUTO_TRACK_CONFIDENCE) {
    return {
      state: 'below-threshold',
      confidence: confidence ?? 0,
      calibrationId: calibration.id,
    }
  }
  return { state: 'ready', confidence, calibrationId: calibration.id }
}

function startGatedTracking(
  opts: { projectId: string; videoId: string; videoPath: string },
  calibrationId: string
): Promise<string | null> {
  return useTrackingStore.getState().startAITracking({
    projectId: opts.projectId,
    videoId: opts.videoId,
    videoPath: opts.videoPath,
    calibrationId,
    frameSkip: AI_TRACKING_FRAME_SKIP,
  })
}

export type FollowTrackingReadiness =
  | { status: 'ready' }
  | { status: 'running' }
  | { status: 'started' }
  | { status: 'busy' }
  | { status: 'calibration-required' }
  | { status: 'needs-field-track' }
  | { status: 'failed' }

/** What each answer of `ensureTrackingForFollow` means for someone who clicked
 *  to follow a player. */
export const FOLLOW_TRACKING_MESSAGE: Record<
  FollowTrackingReadiness['status'],
  string
> = {
  ready: 'telestration.vfx.trackNeedsPlayer',
  running: 'telestration.vfx.trackProcessing',
  started: 'telestration.vfx.trackProcessing',
  busy: 'telestration.vfx.trackBusyOtherClip',
  'calibration-required': 'telestration.vfx.trackNeedsCalibration',
  'needs-field-track': 'aiTracking.needsFieldTrack',
  failed: 'telestration.vfx.trackFailed',
}

/**
 * Ensure the selected clip has player tracks when an analyst explicitly asks
 * an effect to follow a player. Unlike calibration-driven auto-start, this is
 * a direct user action, so it is not gated by the auto confidence threshold —
 * but, like the manual start, it still refuses a moving-camera clip that has
 * no dense field track. A clip that already has tracks is always ready.
 */
export async function ensureTrackingForFollow(opts: {
  projectId: string
  videoId: string
  videoPath: string
}): Promise<FollowTrackingReadiness> {
  let gate: TrackingGate
  try {
    gate = await evaluateTrackingGate(opts)
  } catch (error) {
    logger.error('[telestration] failed to evaluate follow tracking gate', {
      error,
    })
    return { status: 'failed' }
  }

  switch (gate.state) {
    case 'running':
      return { status: gate.sameClip ? 'running' : 'busy' }
    case 'already-tracked':
      return { status: 'ready' }
    case 'no-calibration':
      return { status: 'calibration-required' }
    case 'needs-field-track':
      return { status: 'needs-field-track' }
    case 'below-threshold':
    case 'ready': {
      const jobId = await startGatedTracking(opts, gate.calibrationId)
      return jobId ? { status: 'started' } : { status: 'failed' }
    }
  }
}

/**
 * Start player detection because the analyst asked for it, bypassing only the
 * confidence threshold. Starts on `ready | below-threshold`; every other state
 * is returned untouched so the caller can re-render from it.
 */
export async function startTrackingManually(opts: {
  projectId: string
  videoId: string
  videoPath: string
}): Promise<TrackingGate> {
  const gate = await evaluateTrackingGate(opts)
  if (gate.state === 'ready' || gate.state === 'below-threshold') {
    await startGatedTracking(opts, gate.calibrationId)
  }
  return gate
}

/**
 * Start AI tracking for a clip IFF its calibration is good enough and it isn't
 * already tracked. This is the single automatic trigger now that clip-entry no
 * longer auto-tracks: it's called after the Auto map pass completes and after
 * each manual correction. The recomputed overall confidence is mirrored into
 * the store pill whether or not it clears the bar.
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
  // Don't double-fire: a job is already running, or the clip is already
  // tracked. (Repeated callers: every inline edit / Auto-map completion while
  // confident.)
  const gate = await evaluateTrackingGate({
    projectId: opts.projectId,
    videoId: opts.videoId,
    confidence: opts.confidence,
    ignoreExistingTracks: opts.force,
  })

  if (
    opts.confidence == null &&
    'confidence' in gate &&
    gate.confidence != null
  ) {
    useCalibrationStore.getState().setConfidence(gate.confidence)
  }

  if (gate.state === 'needs-field-track') {
    // Below the bar the panel already explains the wait; only a clip that is
    // otherwise confident enough gets the explicit "run Auto map" notice.
    if (gate.confidence != null && gate.confidence >= AUTO_TRACK_CONFIDENCE) {
      logger.warn(
        '[telestration] skipping AI tracking: moving-camera clip has no dense field track',
        { videoId: opts.videoId }
      )
      useTrackingStore.getState().setAITrackingNotice(
        i18n.t('aiTracking.needsFieldTrack', {
          defaultValue: 'Run Auto map first to track this moving-camera clip.',
        })
      )
    }
    return
  }
  if (gate.state !== 'ready') return
  await startGatedTracking(opts, gate.calibrationId)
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
  /** Project-relative or external clip path — used as `video_id` in the DuckDB schema. */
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
