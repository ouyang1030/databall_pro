import { useEffect, useRef, useState } from 'react'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { commands } from '@/lib/tauri-bindings'
import {
  matchesAiTrackingEventScope,
  type AiTrackingEventScope,
} from '@/features/tracking-ai/utils/aiTrackingEvent'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { logger } from '@/lib/logger'
import type {
  Detection,
  DetectionClass,
  DetectionFrame,
  TeamIndex,
} from '../types'
import {
  resolveTrackFollowAnchor,
  TRACK_FOLLOW_GRACE_MS,
  type TrackFollowAnchor,
} from '../lib/trackFollow'
import { interpolateDetections } from '../lib/detectionInterpolation'
import {
  DEFAULT_SPOTLIGHT_TRAIL_DURATION_MS,
  sampleTrackTrail,
  type TrackTrailSample,
} from '../lib/spotlightTrail'
import {
  DetectionWindowCache,
  type DetectionWindowRange,
} from '../lib/detectionWindowCache'

/**
 * Source of detection frames for the VFX overlay.
 *
 * Hydrates windows of persisted AI detection rows around the playhead, merges
 * the live `tracking-frame-batch` events the Rust consumer emits while a job
 * runs, and answers `getFrameAt(timeSec)` with the latest frame at or before
 * that time — provided it is recent enough to still describe it (see
 * `frameStaleAfterMs`) — its boxes moved on towards the next one. When the job
 * completes the resident windows are
 * dropped and re-read: the job's last step smooths boxes and merges tracklet
 * ids in the database, and the live frames held here predate that.
 *
 * Falls back to a synthetic generator when `useMock` is true (VFX-tool
 * storybook work, or a detached overlay) so the overlay draw loop can be
 * validated standalone.
 */

/**
 * How old the latest frame at or before a time may be and still stand for it.
 *
 * Without a limit, a playhead past the end of what was tracked — or inside a
 * gap — got the last boxes before it, seconds old, and a Follow click bound
 * whichever player had stood there back then. The follow grace already
 * bridges that long; beyond it, only a sparsely sampled track (every Nth frame)
 * justifies more, so twice the local sampling interval is allowed too.
 */
function frameStaleAfterMs(
  frames: readonly TrackingFramePayload[],
  index: number
): number {
  const here = frames[index]?.tsMs
  const next = frames[index + 1]?.tsMs
  const previous = frames[index - 1]?.tsMs
  const interval =
    here === undefined
      ? 0
      : next !== undefined
        ? next - here
        : previous !== undefined
          ? here - previous
          : 0
  return Math.max(TRACK_FOLLOW_GRACE_MS, 2 * interval)
}

const MOCK_FPS = 30

function generateMockFrame(timeSec: number): DetectionFrame {
  const t = timeSec
  return {
    frameIdx: Math.round(t * MOCK_FPS),
    tsMs: Math.round(t * 1000),
    detections: [
      {
        trackId: 1,
        cls: 'player',
        bbox: [0.18 + 0.06 * Math.sin(t * 0.7), 0.32, 0.035, 0.095],
        conf: 0.92,
        team: 0,
      },
      {
        trackId: 2,
        cls: 'player',
        bbox: [
          0.5 + 0.16 * Math.cos(t * 0.35),
          0.5 + 0.12 * Math.sin(t * 0.35),
          0.035,
          0.095,
        ],
        conf: 0.88,
        team: 0,
      },
      {
        trackId: 3,
        cls: 'player',
        bbox: [0.12 + ((t * 0.04) % 0.7), 0.72, 0.035, 0.095],
        conf: 0.85,
        team: 1,
      },
      {
        trackId: 4,
        cls: 'goalkeeper',
        bbox: [0.82, 0.42, 0.035, 0.095],
        conf: 0.95,
        team: 1,
      },
      {
        cls: 'ball',
        bbox: [
          0.4 + 0.22 * Math.sin(t * 2.1),
          0.52 + 0.08 * Math.cos(t * 2.4),
          0.012,
          0.02,
        ],
        conf: 0.74,
      },
    ],
  }
}

/** Wire-format payload the Rust consumer emits for each tracked frame.
 *  Matches the `TrackedFrame` Rust struct (camelCase via serde rename_all).
 *  bbox is `[x, y, w, h]` in source-resolution PIXELS, not normalized. */
interface TrackingFramePayload {
  frameIdx: number
  tsMs: number
  detections: readonly {
    trackId?: number | null
    cls: string
    bbox: [number, number, number, number]
    conf: number
    team?: number | null
  }[]
}

interface TrackingFrameBatchEventPayload extends AiTrackingEventScope {
  /** Frames in capture order; the cache merges them as a live sequence. */
  frames: TrackingFramePayload[]
}

interface NormalizeBy {
  width: number
  height: number
}

function normalize(
  payload: TrackingFramePayload,
  dims: NormalizeBy | null
): DetectionFrame {
  const w = dims?.width ?? 1
  const h = dims?.height ?? 1
  const detections: Detection[] = payload.detections
    .filter(d => isKnownClass(d.cls))
    .map(d => ({
      trackId: d.trackId ?? undefined,
      cls: d.cls as DetectionClass,
      bbox: [
        d.bbox[0] / w,
        d.bbox[1] / h,
        d.bbox[2] / w,
        d.bbox[3] / h,
      ] as const,
      conf: d.conf,
      team: isTeamIndex(d.team) ? d.team : undefined,
    }))
  return {
    frameIdx: payload.frameIdx,
    tsMs: payload.tsMs,
    detections,
  }
}

function isKnownClass(cls: string): cls is DetectionClass {
  return (
    cls === 'player' ||
    cls === 'goalkeeper' ||
    cls === 'referee' ||
    cls === 'ball'
  )
}

function isTeamIndex(value: number | null | undefined): value is TeamIndex {
  return value === 0 || value === 1
}

export interface UseDetectionFramesOptions {
  /** Force the synthetic generator (storybook / detached overlay testing). */
  useMock?: boolean
  /** Source video pixel dimensions used to normalize wire bboxes to [0,1]. */
  sourceVideoSize?: NormalizeBy | null
  /** Project scope for hydrating persisted AI detection rows. */
  projectId?: string | null
  /** Clip/video id for hydrating persisted AI detection rows. */
  videoId?: string | null
}

export interface UseDetectionFramesResult {
  /** Ensure the resident DB window for an offline/export frame is hydrated. */
  prepareFrameAt: (timeSec: number) => Promise<void>
  /** Latest detection frame at or before the given video time, or null when
   *  there is none recent enough to describe it. */
  getFrameAt: (timeSec: number) => DetectionFrame | null
  /** Smooth player anchor with short track-loss grace for bound effects. */
  getTrackAnchorAt: (
    timeSec: number,
    trackId: number
  ) => TrackFollowAnchor | null
  /** Bounded past samples for a player trail, resolved from source time. */
  getTrackTrailAt: (
    timeSec: number,
    trackId: number,
    durationMs?: number
  ) => TrackTrailSample[]
}

export function useDetectionFrames(
  _clipPath?: string | null,
  options: UseDetectionFramesOptions = {}
): UseDetectionFramesResult {
  // Buffer holds RAW wire frames (bbox in source pixels), sorted ascending by
  // tsMs. Normalization to [0,1] is deferred to read time (`getFrameAt`) so a
  // frame buffered before the <video> element reported its dimensions still
  // renders correctly once the size is known — hydration used to normalize
  // against a null size and leave every overlay offscreen.
  const buffer = useRef<readonly TrackingFramePayload[]>([])
  const windowCache = useRef(new DetectionWindowCache<TrackingFramePayload>())
  const ensureWindowRef = useRef<(timeSec: number) => Promise<void>>(() =>
    Promise.resolve()
  )
  const sizeRef = useRef<NormalizeBy | null>(options.sourceVideoSize ?? null)
  const [hydrationRevision, setHydrationRevision] = useState(0)

  useEffect(() => {
    sizeRef.current = options.sourceVideoSize ?? null
  }, [options.sourceVideoSize])

  useEffect(() => {
    const cache = windowCache.current
    // Always reset the buffer when the clip changes — even before the new
    // listener attaches. Without this, a stale frame from the previous clip
    // could survive the listener swap and get returned by `getFrameAt` for
    // an unrelated time on the new clip.
    buffer.current = []
    cache.clear()
    ensureWindowRef.current = () => Promise.resolve()

    if (options.useMock) return

    let unlisten: UnlistenFn | null = null
    let cancelled = false
    let loadEpoch = 0
    let liveJobId: string | null = null
    let lastActiveMs = 0
    const pending = new Map<number, { epoch: number; promise: Promise<void> }>()

    const refreshBuffer = (notify: boolean) => {
      buffer.current = cache.frames()
      if (notify) setHydrationRevision(revision => revision + 1)
    }

    const loadWindow = (range: DetectionWindowRange): Promise<void> => {
      if (!options.projectId || !options.videoId || cache.has(range.index)) {
        return Promise.resolve()
      }
      const requestEpoch = loadEpoch
      const existing = pending.get(range.index)
      if (existing?.epoch === requestEpoch) return existing.promise

      const request = commands
        .loadAiDetectionFrameWindow(
          options.projectId,
          options.videoId,
          range.startMs,
          range.endMs
        )
        .then(result => {
          if (
            cancelled ||
            requestEpoch !== loadEpoch ||
            result.status !== 'ok'
          ) {
            return
          }
          cache.put(range.index, result.data as TrackingFramePayload[])
          refreshBuffer(true)
        })
        .catch(() => {
          // Hydration failure is non-fatal; live events can still populate.
        })
      pending.set(range.index, { epoch: requestEpoch, promise: request })
      void request.finally(() => {
        if (pending.get(range.index)?.promise === request) {
          pending.delete(range.index)
        }
      })
      return request
    }

    const ensureWindow = async (timeSec: number): Promise<void> => {
      lastActiveMs = Math.max(0, timeSec * 1000)
      const ranges = cache.activate(lastActiveMs)
      // A far seek can synchronously evict the previous resident range.
      refreshBuffer(false)
      await Promise.all(ranges.map(loadWindow))
    }
    ensureWindowRef.current = ensureWindow

    if (options.projectId && options.videoId) {
      void ensureWindow(0)
    }
    void (async () => {
      try {
        // Frames arrive one batch per event rather than one event per frame:
        // the pipeline already produces and persists them in batches, and
        // re-emitting them individually cost ~135,000 IPC messages per match,
        // each waking every open window to run the scope check below and then
        // discard the payload.
        const fn = await listen<TrackingFrameBatchEventPayload>(
          'tracking-frame-batch',
          event => {
            if (cancelled) return
            const active = useTrackingStore.getState().aiTracking
            if (
              !active.jobId ||
              !active.projectId ||
              !active.videoId ||
              !options.projectId ||
              !options.videoId ||
              active.projectId !== options.projectId ||
              active.videoId !== options.videoId ||
              !matchesAiTrackingEventScope(event.payload, {
                jobId: active.jobId,
                projectId: active.projectId,
                videoId: active.videoId,
              })
            ) {
              return
            }
            const frames = event.payload.frames
            const first = frames[0]
            if (!first) return
            if (liveJobId !== event.payload.jobId) {
              liveJobId = event.payload.jobId
              loadEpoch += 1
              pending.clear()
              cache.clear()
              cache.activate(first.tsMs)
            }
            // Merge every frame, then refresh once: the refresh is per batch
            // rather than per frame, which is the other half of the saving.
            let merged = false
            for (const frame of frames) {
              if (cache.mergeLive(frame)) merged = true
            }
            if (merged) {
              // Playback already redraws for live frames; avoid a React render
              // per event and let draw callbacks read the refreshed ref.
              refreshBuffer(false)
            }
          }
        )
        if (cancelled) {
          fn()
        } else {
          unlisten = fn
        }
      } catch (error) {
        logger.error('Failed to subscribe to live detection frames', { error })
      }
    })()

    // A finished job rewrites what it wrote: the final smoothing pass moves
    // boxes and merges tracklet ids in the database. Live frames merged into
    // the resident windows marked them as loaded, so they would otherwise
    // keep the pre-merge ids for the rest of the session — and a Follow bound
    // to one of those ids breaks on the next open.
    let unlistenComplete: UnlistenFn | null = null
    void listen<AiTrackingEventScope>('ai-tracking-complete', event => {
      if (
        cancelled ||
        event.payload.projectId !== options.projectId ||
        event.payload.videoId !== options.videoId
      ) {
        return
      }
      loadEpoch += 1
      liveJobId = null
      pending.clear()
      cache.clear()
      refreshBuffer(true)
      void ensureWindow(lastActiveMs / 1000)
    })
      .then(fn => {
        if (cancelled) fn()
        else unlistenComplete = fn
      })
      .catch(error =>
        logger.error('Failed to subscribe to AI tracking completion', { error })
      )

    return () => {
      cancelled = true
      if (unlisten) unlisten()
      unlistenComplete?.()
      buffer.current = []
      cache.clear()
      ensureWindowRef.current = () => Promise.resolve()
      pending.clear()
    }
  }, [options.useMock, _clipPath, options.projectId, options.videoId])

  // No hand-written useCallback here: React Compiler memoizes these, and the
  // `void hydrationRevision` reads below make a loaded window publish new
  // callbacks — the signal paused redraws depend on.
  const prepareFrameAt = async (timeSec: number): Promise<void> => {
    if (options.useMock) return
    await ensureWindowRef.current(timeSec)
  }

  const getFrameAt = (timeSec: number): DetectionFrame | null => {
    // Loading a window increments this value to publish the ref-backed
    // buffer and intentionally replace the callback for paused redraws.
    void hydrationRevision
    if (options.useMock) return generateMockFrame(timeSec)
    ensureWindowRef.current(timeSec)
    const targetMs = timeSec * 1000
    const frames = buffer.current
    if (frames.length === 0) return null

    // Binary search for the largest frame with tsMs <= targetMs.
    let lo = 0
    let hi = frames.length - 1
    let best = -1
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1
      const candidate = frames[mid] as TrackingFramePayload
      if (candidate.tsMs <= targetMs) {
        best = mid
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    if (best === -1) return null
    const raw = frames[best]
    if (!raw || targetMs - raw.tsMs > frameStaleAfterMs(frames, best)) {
      return null
    }
    // Normalize against the CURRENT video size, not whatever it was when the
    // frame arrived — see the buffer comment above.
    const frame = normalize(raw, sizeRef.current)
    const next = frames[best + 1]
    return next
      ? interpolateDetections(frame, normalize(next, sizeRef.current), targetMs)
      : frame
  }

  const getTrackAnchorAt = (
    timeSec: number,
    trackId: number
  ): TrackFollowAnchor | null => {
    void hydrationRevision
    if (options.useMock) {
      return resolveTrackFollowAnchor(
        [generateMockFrame(timeSec)],
        timeSec * 1000,
        trackId
      )
    }
    ensureWindowRef.current(timeSec)
    const targetMs = timeSec * 1000
    const frames = buffer.current
    if (frames.length === 0) return null

    // Find the raw frame immediately before the playhead, then normalize only
    // the small ±grace window needed for interpolation. This stays cheap even
    // for hour-long clips and always uses the latest source dimensions.
    let lo = 0
    let hi = frames.length - 1
    let before = -1
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1
      const candidate = frames[mid] as TrackingFramePayload
      if (candidate.tsMs <= targetMs) {
        before = mid
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }

    const window: DetectionFrame[] = []
    for (let i = before; i >= 0; i--) {
      const raw = frames[i]
      if (!raw || targetMs - raw.tsMs > TRACK_FOLLOW_GRACE_MS) break
      window.unshift(normalize(raw, sizeRef.current))
    }
    for (let i = before + 1; i < frames.length; i++) {
      const raw = frames[i]
      if (!raw || raw.tsMs - targetMs > TRACK_FOLLOW_GRACE_MS) break
      window.push(normalize(raw, sizeRef.current))
    }
    return resolveTrackFollowAnchor(window, targetMs, trackId)
  }

  const getTrackTrailAt = (
    timeSec: number,
    trackId: number,
    durationMs = DEFAULT_SPOTLIGHT_TRAIL_DURATION_MS
  ): TrackTrailSample[] => {
    const targetMs = Math.max(0, timeSec * 1000)
    if (!Number.isFinite(durationMs) || durationMs <= 0) return []

    if (options.useMock) {
      const frames: DetectionFrame[] = []
      const cutoffMs = Math.max(0, targetMs - durationMs)
      for (let timeMs = cutoffMs; timeMs <= targetMs; timeMs += 100) {
        frames.push(generateMockFrame(timeMs / 1000))
      }
      if (frames.at(-1)?.tsMs !== targetMs) {
        frames.push(generateMockFrame(targetMs / 1000))
      }
      return sampleTrackTrail(frames, targetMs, trackId, durationMs)
    }

    ensureWindowRef.current(timeSec)
    const frames = buffer.current
    if (frames.length === 0) return []
    const cutoffMs = Math.max(0, targetMs - durationMs)

    let lo = 0
    let hi = frames.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      const candidate = frames[mid]
      if (candidate && candidate.tsMs < cutoffMs) lo = mid + 1
      else hi = mid
    }

    const window: DetectionFrame[] = []
    for (let index = lo; index < frames.length; index += 1) {
      const raw = frames[index]
      if (!raw || raw.tsMs > targetMs) break
      window.push(normalize(raw, sizeRef.current))
    }
    const samples = sampleTrackTrail(window, targetMs, trackId, durationMs)
    const anchor = getTrackAnchorAt(timeSec, trackId)
    const last = samples.at(-1)
    if (anchor && (!last || last.tsMs < targetMs)) {
      samples.push({ tsMs: targetMs, feet: anchor.feet })
    }
    return samples
  }

  return { prepareFrameAt, getFrameAt, getTrackAnchorAt, getTrackTrailAt }
}
