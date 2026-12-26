/**
 * LiveVideoPlayer — HLS-based DVR-capable live stream player
 *
 * Architecture:
 *   FFmpeg → HLS segments (disk) → Rust HTTP server → hls.js → <video>
 *
 * Features:
 * - Full DVR: timeline grows as recording progresses; user can scrub back freely
 * - "🔴 LIVE" button to jump back to the live edge
 * - Auto-reconnect (exponential backoff, 3 attempts) when the backend crashes
 * - Duration polling to keep playbackStore in sync with growing HLS playlist
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Hls from 'hls.js'
import { toast } from 'sonner'
import i18n from '@/i18n/config'
import {
  stopLiveCaptureIfActive,
  useLiveStore,
} from '@/shared/stores/liveStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { listen } from '@tauri-apps/api/event'
import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'

/** Seconds from live edge that still counts as "at live" */
const LIVE_EDGE_THRESHOLD_S = 5

/** Maximum auto-reconnect attempts after an unexpected interruption */
const MAX_RECONNECT_ATTEMPTS = 3

/** Module-level guard so overlapping 'live-capture-interrupted' events
 *  never spawn parallel reconnect loops — the second arrival silently returns. */
let reconnectInFlight = false

/**
 * Attempt to restart the HLS live capture after an unexpected interruption.
 *
 * Passes the session's current recording path back to the backend, which
 * recognises it as the same session and records the next segment
 * (`<stem>_partN.mp4`) instead of reopening the file. Stopping the session
 * joins the segments back into the first path, so the project's `videoPath`
 * stays valid and holds everything recorded before and after the drop. Only
 * the frames between the crash and the reconnect are missing.
 *
 * (Reopening the original path — what this used to rely on — truncated the
 * whole recording, and a reconnect that then failed deleted it.)
 *
 * The new HLS playlist starts at zero. The session reports the duration
 * of the preceding MP4 parts so that tags stay on the recorded timeline.
 */
async function attemptReconnect(interruptReason: string): Promise<void> {
  const session = useLiveStore.getState().liveIndex
  const canReconnect = () => {
    const current = useLiveStore.getState()
    return (
      current.liveIndex === session &&
      !current.stopError &&
      (current.status === 'running' || current.status === 'reconnecting')
    )
  }
  if (!canReconnect()) return
  if (reconnectInFlight) {
    logger.debug('Reconnect already in progress — ignoring duplicate trigger')
    return
  }
  reconnectInFlight = true
  try {
    for (let attempt = 0; attempt < MAX_RECONNECT_ATTEMPTS; attempt++) {
      if (!canReconnect()) return
      const store = useLiveStore.getState()
      const { captureSource, recordingPath } = store

      // The source says what to reconnect to, the recording path which
      // session to continue.
      if (!captureSource || !recordingPath) {
        store.setError(interruptReason)
        return
      }

      const delayMs = 1000 * Math.pow(2, attempt)
      store.setStatus('reconnecting')
      store.incrementReconnectAttempts()

      logger.info(
        `Live reconnect attempt ${attempt + 1}/${MAX_RECONNECT_ATTEMPTS} in ${delayMs}ms (target: ${recordingPath})`
      )
      await new Promise<void>(resolve => setTimeout(resolve, delayMs))

      // User (or another code path) moved the session out of reconnecting state
      // while we were waiting — bail immediately so we don't clobber that state.
      if (!canReconnect()) return

      try {
        const result = await commands.startLiveCapture(
          captureSource,
          recordingPath
        )
        if (!canReconnect()) return
        if (result.status === 'ok') {
          const s = result.data
          // s.recording_path is the new segment. The next reconnect passes
          // it back, and the backend continues the same session from it;
          // the project keeps pointing at the first segment's path.
          useLiveStore
            .getState()
            .setSession(s.hls_url, s.recording_path, s.fps, s.recorded_seconds)
          logger.info('Live capture reconnected successfully', {
            recordingPath: s.recording_path,
          })
          return
        }
        logger.warn(`Reconnect attempt ${attempt + 1} failed`, {
          error: result.error.message,
        })
      } catch (e) {
        logger.warn(`Reconnect attempt ${attempt + 1} threw`, { error: e })
      }
    }

    if (!canReconnect()) return
    useLiveStore.getState().setError(
      i18n.t('video.live.reconnectFailed', {
        attempts: MAX_RECONNECT_ATTEMPTS,
      })
    )
  } finally {
    reconnectInFlight = false
  }
}

interface LiveVideoPlayerProps extends React.VideoHTMLAttributes<HTMLVideoElement> {
  videoRef: React.RefObject<HTMLVideoElement | null>
}

export function LiveVideoPlayer({ videoRef, ...props }: LiveVideoPlayerProps) {
  const { t } = useTranslation()
  const hlsRef = useRef<Hls | null>(null)
  const [isAtLiveEdge, setIsAtLiveEdge] = useState(true)

  const hlsUrl = useLiveStore(state => state.hlsUrl)
  const status = useLiveStore(state => state.status)
  const errorMessage = useLiveStore(state => state.errorMessage)
  const stopError = useLiveStore(state => state.stopError)
  const reconnectAttempts = useLiveStore(state => state.reconnectAttempts)

  // ── hls.js lifecycle ──────────────────────────────────────────────────────
  useEffect(() => {
    if (!hlsUrl || !videoRef.current) return

    const video = videoRef.current

    // Tear down any previous instance
    if (hlsRef.current) {
      hlsRef.current.destroy()
      hlsRef.current = null
    }

    logger.info('LiveVideoPlayer: attaching hls.js', { hlsUrl })

    const hls = new Hls({
      // DVR: expose the full recorded history as a seekable timeline.
      liveDurationInfinity: false, // finite growing duration → scrubber works
      // Keep only a bounded window of decoded media in the MSE SourceBuffer.
      // The previous 3600 s kept ~1 h of 1080p video resident in memory,
      // which blew past the browser's SourceBuffer quota and forced hls.js
      // into constant eviction + GC churn — stuttering BOTH the <video> and
      // (because that churn runs on the main thread) the timeline playhead.
      // DVR scrub-back still works: every segment stays in the playlist
      // (hls_list_size=0 on the server) and is re-fetched on demand when the
      // user seeks into an evicted region.
      backBufferLength: 90,
      maxBufferLength: 20, // seconds buffered ahead (target)
      maxMaxBufferLength: 60, // hard ceiling so a stall can't balloon memory
      // Demux/transmux MPEG-TS → fMP4 off the main thread. The local preview
      // is 1 s TS segments at source resolution (up to 1080p); doing this
      // inline would block rendering and input every segment boundary.
      enableWorker: true,
      // Initial latency: enter playback ~1 segment (~2 s) behind live edge.
      // This only governs WHERE we start when first attaching; once the
      // user scrubs back the position is theirs to control.
      liveSyncDurationCount: 1,
      // Disable hls.js's "you're too far behind live, snap forward"
      // auto-seek. The default behaviour (`liveMaxLatencyDurationCount:
      // 3`) jerked the user back to the live edge ~6 s after they
      // clicked an older frame in the timeline, defeating the entire
      // point of DVR. Setting this to Infinity lets the user sit at any
      // point in the recorded buffer; if they want the live edge again
      // they can click the "Jump to Live" button (which still works).
      // Note: forward playback through new segments still happens
      // naturally — this flag only controls the forced catch-up seek,
      // not normal frame progression.
      liveMaxLatencyDurationCount: Infinity,
      // Retry on network hiccups
      manifestLoadingMaxRetry: 20,
      manifestLoadingRetryDelay: 1000,
      levelLoadingMaxRetry: 20,
      fragLoadingMaxRetry: 20,
    })

    hls.loadSource(hlsUrl)
    hls.attachMedia(video)

    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      logger.info('hls.js MANIFEST_PARSED — starting playback')
      // Kick off playback exactly once, from the manifest-parsed event.
      // (We deliberately omit `autoPlay` on the <video> tag so these
      // two code paths do not race and surface harmless AbortError.)
      video.play().catch(err => {
        if (err.name !== 'AbortError') {
          logger.error('Failed to start live playback', { error: err })
        }
      })
    })

    // Track repeated media recovery attempts so we don't loop forever on a
    // permanently broken segment (e.g. corrupted encoder state).
    let mediaRecoveryAttempts = 0
    const MAX_MEDIA_RECOVERY = 2

    hls.on(Hls.Events.ERROR, (_evt, data) => {
      logger.error('hls.js error', {
        type: data.type,
        details: data.details,
        fatal: data.fatal,
      })
      if (!data.fatal) return

      switch (data.type) {
        case Hls.ErrorTypes.NETWORK_ERROR:
          logger.warn('hls.js fatal network error — attempting recovery')
          hls.startLoad()
          break
        case Hls.ErrorTypes.MEDIA_ERROR:
          if (mediaRecoveryAttempts >= MAX_MEDIA_RECOVERY) {
            logger.error('hls.js media recovery exhausted — surfacing error')
            useLiveStore
              .getState()
              .setError(
                i18n.t('video.live.playbackError', { message: data.details })
              )
            break
          }
          mediaRecoveryAttempts += 1
          logger.warn(
            `hls.js fatal media error — recovery attempt ${mediaRecoveryAttempts}`
          )
          hls.recoverMediaError()
          break
        default:
          useLiveStore
            .getState()
            .setError(
              i18n.t('video.live.playbackError', { message: data.details })
            )
      }
    })

    hlsRef.current = hls

    return () => {
      logger.info('LiveVideoPlayer: destroying hls.js instance')
      hls.destroy()
      hlsRef.current = null
    }
  }, [hlsUrl, videoRef])

  // ── Duration polling: keep playbackStore in sync with growing playlist ──
  useEffect(() => {
    if (status !== 'running' && status !== 'reconnecting') return

    const interval = setInterval(() => {
      const video = videoRef.current
      if (!video || !isFinite(video.duration) || video.duration <= 0) return

      usePlaybackStore
        .getState()
        .updateLiveDuration(
          video.duration + useLiveStore.getState().recordedSeconds
        )

      const distanceFromEdge = video.duration - video.currentTime
      setIsAtLiveEdge(distanceFromEdge < LIVE_EDGE_THRESHOLD_S)
    }, 1000)

    return () => clearInterval(interval)
  }, [status, videoRef])

  // ── Backend crash listener ─────────────────────────────────────────────
  useEffect(() => {
    let unlistenFn: (() => void) | null = null
    let cancelled = false

    listen<string>('live-capture-interrupted', event => {
      if (cancelled) return
      logger.warn('Live capture interrupted by backend', {
        payload: event.payload,
      })
      attemptReconnect(event.payload)
    })
      .then(fn => {
        // Component already unmounted before subscription completed → unsubscribe now.
        if (cancelled) fn()
        else unlistenFn = fn
      })
      .catch(e =>
        logger.error('Failed to subscribe to live-capture-interrupted', {
          error: e,
        })
      )

    return () => {
      cancelled = true
      unlistenFn?.()
    }
  }, [])

  // ── Source ended ───────────────────────────────────────────────────────
  // The broadcaster stopped and FFmpeg exited cleanly. Not a failure, so no
  // reconnect: finish the session (which joins any reconnect segments into
  // the project's video) and let VideoPanel switch to playing the file.
  useEffect(() => {
    let unlistenFn: (() => void) | null = null
    let cancelled = false

    listen('live-capture-ended', () => {
      if (cancelled) return
      logger.info('Live source ended; finishing the capture session')
      void stopLiveCaptureIfActive().then(stopped => {
        if (stopped) toast.success(i18n.t('newLiveProject.streamEnded'))
      })
    })
      .then(fn => {
        if (cancelled) fn()
        else unlistenFn = fn
      })
      .catch(e =>
        logger.error('Failed to subscribe to live-capture-ended', {
          error: e,
        })
      )

    return () => {
      cancelled = true
      unlistenFn?.()
    }
  }, [])

  // ── Jump to live edge ──────────────────────────────────────────────────
  const jumpToLive = () => {
    const video = videoRef.current
    if (!video) return
    // Seeking exactly to `duration` can land past the last keyframe on some
    // WebKit builds, leaving playback stalled. Back off ~0.25 s so the media
    // element can resume decoding on the trailing segment.
    const target =
      isFinite(video.duration) && video.duration > 0.5
        ? video.duration - 0.25
        : video.duration
    // React Compiler treats refs read into a const as immutable, but mutating
    // a media element's currentTime is the canonical DOM op for seeking.
    // eslint-disable-next-line react-compiler/react-compiler
    video.currentTime = target
    video.play().catch(err => {
      if (err?.name !== 'AbortError')
        logger.debug('jumpToLive play rejected', { error: err })
    })
    setIsAtLiveEdge(true)
  }

  // ── Overlays ──────────────────────────────────────────────────────────
  const showReconnecting = status === 'reconnecting'
  const showConnecting = status === 'starting'
  const showError = status === 'error' || stopError !== null
  const showLiveBadge = !showError && status === 'running' && isAtLiveEdge
  const showJumpToLive = !showError && status === 'running' && !isAtLiveEdge

  return (
    <div className="live-player-container w-full h-full relative flex items-center justify-center bg-black overflow-hidden">
      {/*
       * `max-h-full max-w-full` lets the element shrink to the container,
       * `object-contain` preserves the source's intrinsic aspect ratio so
       * a 16:9 capture card never gets stretched into the panel's box (the
       * default behaviour without these classes — observed on Windows,
       * where dshow devices were rendering noticeably zoomed/distorted).
       * Mirrors the styling already used by the file-based <video> in
       * VideoPanel so live and recorded modes look identical.
       */}
      {/*
       * No hardcoded `muted` attribute — users want to hear the source
       * audio (commentary on a match feed, capture-card HDMI audio,
       * etc.). The `muted` attribute used to be set here as a workaround
       * for WebKit's autoplay policy (browsers only allow programmatic
       * play() when the video is muted or after a user gesture), but
       * Tauri's WKWebView is more permissive and the MANIFEST_PARSED
       * play() call catches NotAllowedError if it ever does come back
       * — in that case the user can press Space / click the video to
       * resume manually. The context-menu Mute toggle is still
       * available if they want to silence playback intentionally.
       */}
      <video
        ref={videoRef}
        playsInline
        className="max-h-full max-w-full object-contain"
        {...props}
      />

      {showConnecting && (
        <div style={overlayStyle}>
          <div style={{ fontSize: 32 }}>⏳</div>
          <span style={{ fontSize: 14 }}>{t('video.live.connecting')}</span>
          <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.5)' }}>
            {t('video.live.waitingForSegment')}
          </span>
        </div>
      )}

      {showReconnecting && (
        <div style={overlayStyle}>
          <div style={{ fontSize: 32 }}>🔄</div>
          <span style={{ fontSize: 14 }}>{t('video.live.reconnecting')}</span>
          <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.5)' }}>
            {t('video.live.reconnectAttempt', {
              current: Math.min(reconnectAttempts, MAX_RECONNECT_ATTEMPTS),
              total: MAX_RECONNECT_ATTEMPTS,
            })}
          </span>
        </div>
      )}

      {showError && (
        <div
          style={{
            ...overlayStyle,
            color: '#ef4444',
            fontSize: 14,
            padding: 24,
            textAlign: 'center',
          }}
        >
          <span className="whitespace-pre-wrap break-all">
            {stopError || errorMessage || t('video.live.connectionLost')}
          </span>
          <button
            type="button"
            className="pointer-events-auto rounded bg-background px-3 py-2 text-foreground"
            onClick={() => {
              void stopLiveCaptureIfActive()
            }}
          >
            {stopError ? t('about.retry') : t('video.live.stop')}
          </button>
        </div>
      )}

      {/* 🔴 LIVE badge (at live edge) */}
      {showLiveBadge && (
        <div
          style={{
            position: 'absolute',
            top: 12,
            right: 12,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 10px',
            borderRadius: 6,
            backgroundColor: 'rgba(0,0,0,0.6)',
            backdropFilter: 'blur(4px)',
            fontSize: 12,
            fontFamily: 'monospace',
            color: '#fff',
            userSelect: 'none',
          }}
        >
          <div
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              backgroundColor: '#ef4444',
              boxShadow: '0 0 6px #ef4444',
            }}
          />
          <span>{t('video.live.live')}</span>
        </div>
      )}

      {/* ⏪ Jump to LIVE button (behind live edge) */}
      {showJumpToLive && (
        <button
          onClick={jumpToLive}
          style={{
            position: 'absolute',
            top: 12,
            right: 12,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '5px 12px',
            borderRadius: 6,
            backgroundColor: 'rgba(239,68,68,0.85)',
            backdropFilter: 'blur(4px)',
            border: 'none',
            fontSize: 12,
            fontFamily: 'monospace',
            color: '#fff',
            cursor: 'pointer',
            userSelect: 'none',
          }}
          title={t('video.live.jumpToLive')}
        >
          ▶ {t('video.live.live')}
        </button>
      )}
    </div>
  )
}

const overlayStyle: React.CSSProperties = {
  position: 'absolute',
  inset: 0,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  backgroundColor: 'rgba(0, 0, 0, 0.85)',
  color: '#fff',
  gap: 12,
}
