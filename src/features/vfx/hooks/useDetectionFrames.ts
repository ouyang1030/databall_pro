import { useCallback, useEffect, useRef } from 'react'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { commands } from '@/lib/bindings'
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
import {
  DEFAULT_SPOTLIGHT_TRAIL_DURATION_MS,
  sampleTrackTrail,
  type TrackTrailSample,
} from '../lib/spotlightTrail'

/**
 * Source of detection frames for the VFX overlay.
 *
 * Subscribes to the `tracking-frame` Tauri event the Rust consumer emits
 * after each AI sidecar FrameBatch, buffers frames by `tsMs`, and answers
 * `getFrameAt(timeSec)` via binary search.
 *
 * Falls back to a synthetic generator when `useMock` is true (set during
 * VFX-tool storybook work or when no sidecar is running) so the overlay
 * draw loop can be validated standalone.
 */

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
  /** Detection frame nearest to the given video time, or null if none. */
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
  const buffer = useRef<TrackingFramePayload[]>([])
  const sizeRef = useRef<NormalizeBy | null>(options.sourceVideoSize ?? null)

  useEffect(() => {
    sizeRef.current = options.sourceVideoSize ?? null
  }, [options.sourceVideoSize])

  useEffect(() => {
    // Always reset the buffer when the clip changes — even before the new
    // listener attaches. Without this, a stale frame from the previous clip
    // could survive the listener swap and get returned by `getFrameAt` for
    // an unrelated time on the new clip.
    buffer.current = []

    if (options.useMock) return

    let unlisten: UnlistenFn | null = null
    let cancelled = false
    if (options.projectId && options.videoId) {
      void commands
        .loadAiDetectionFramesForVideo(options.projectId, options.videoId)
        .then(result => {
          if (cancelled || result.status !== 'ok') return
          // Only seed from persisted rows when the live stream hasn't already
          // delivered frames for this clip. A running / just-finished job is
          // the fresher source; clobbering it with a stale snapshot — or with
          // an empty read taken before the job wrote its first batch — is what
          // used to blank the overlay after a re-track.
          if (buffer.current.length > 0) return
          buffer.current = (result.data as TrackingFramePayload[])
            .slice()
            .sort((a, b) => a.tsMs - b.tsMs)
        })
        .catch(() => {
          // Hydration failure is non-fatal; live events can still populate.
        })
    }
    void (async () => {
      try {
        const fn = await listen<TrackingFramePayload>(
          'tracking-frame',
          event => {
            // Late-arriving event from a previous clip's job — drop it
            // instead of poisoning the new clip's buffer. Tauri events are
            // window-scoped so the same listener fires for every job; we
            // can't filter by jobId without protocol churn, so this is a
            // best-effort guard against the clip-switch race window.
            if (cancelled) return
            const payload = event.payload
            const buf = buffer.current
            const last = buf[buf.length - 1]
            // A live frame at or before the last buffered timestamp marks a new
            // tracking run (a re-track restarts at tsMs 0) or replayed /
            // out-of-order delivery. The prior run's frames share this clip's
            // tsMs grid, so appending would leave the buffer non-monotonic —
            // and the getFrameAt binary search (which assumes ascending tsMs)
            // would then resolve every earlier time to a STALE frame, leaving
            // the overlay blank until the final frame. Drop the stale run so
            // the new one fully replaces it and the buffer stays sorted.
            if (last && payload.tsMs <= last.tsMs) {
              buf.length = 0
            }
            buf.push(payload)
            // Cap memory — 30 fps × 1 h = 108k frames × ~25 entries each.
            // splice(0, N) is O(remaining); fine at this rate, switch to
            // a ring buffer if call frequency ever climbs.
            if (buf.length > 200_000) {
              buf.splice(0, buf.length - 200_000)
            }
          }
        )
        if (cancelled) {
          fn()
        } else {
          unlisten = fn
        }
      } catch {
        // Listen failures are non-fatal: the overlay just stays empty.
      }
    })()

    return () => {
      cancelled = true
      if (unlisten) unlisten()
      buffer.current = []
    }
  }, [options.useMock, _clipPath, options.projectId, options.videoId])

  const getFrameAt = useCallback(
    (timeSec: number): DetectionFrame | null => {
      if (options.useMock) return generateMockFrame(timeSec)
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
      // Normalize against the CURRENT video size, not whatever it was when the
      // frame arrived — see the buffer comment above.
      return raw ? normalize(raw, sizeRef.current) : null
    },
    [options.useMock]
  )

  const getTrackAnchorAt = useCallback(
    (timeSec: number, trackId: number): TrackFollowAnchor | null => {
      if (options.useMock) {
        return resolveTrackFollowAnchor(
          [generateMockFrame(timeSec)],
          timeSec * 1000,
          trackId
        )
      }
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
    },
    [options.useMock]
  )

  const getTrackTrailAt = useCallback(
    (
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
    },
    [getTrackAnchorAt, options.useMock]
  )

  return { getFrameAt, getTrackAnchorAt, getTrackTrailAt }
}
