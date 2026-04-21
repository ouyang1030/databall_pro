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
import Hls from 'hls.js'
import { useLiveStore } from '@/store/live-store'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { listen } from '@tauri-apps/api/event'
import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'

/** Seconds from live edge that still counts as "at live" */
const LIVE_EDGE_THRESHOLD_S = 5

/** Maximum auto-reconnect attempts after an unexpected interruption */
const MAX_RECONNECT_ATTEMPTS = 3

/**
 * Attempt to restart the HLS live capture after an unexpected interruption.
 * Creates a new recording segment on each attempt; the HLS URL changes when
 * a new session is started, so hls.js reloads automatically via store update.
 */
async function attemptReconnect(interruptReason: string): Promise<void> {
  for (let attempt = 0; attempt < MAX_RECONNECT_ATTEMPTS; attempt++) {
    const store = useLiveStore.getState()
    const { captureSource, recordingDir } = store

    if (!captureSource || !recordingDir) {
      store.setError(interruptReason)
      return
    }

    const delayMs = 1000 * Math.pow(2, attempt)
    store.setStatus('reconnecting')
    store.incrementReconnectAttempts()

    logger.info(`Live reconnect attempt ${attempt + 1}/${MAX_RECONNECT_ATTEMPTS} in ${delayMs}ms`)
    await new Promise<void>(resolve => setTimeout(resolve, delayMs))

    if (useLiveStore.getState().status !== 'reconnecting') return // user cancelled

    try {
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      const result = await commands.startLiveCapture(
        captureSource,
        `${recordingDir}/live_${ts}.mp4`
      )
      if (result.status === 'ok') {
        const s = result.data
        useLiveStore.getState().setSession(s.hls_url, s.recording_path)
        logger.info('Live capture reconnected successfully')
        return
      }
      logger.warn(`Reconnect attempt ${attempt + 1} failed`, { error: result.error.message })
    } catch (e) {
      logger.warn(`Reconnect attempt ${attempt + 1} threw`, { error: e })
    }
  }

  useLiveStore.getState().setError(
    `Stream lost. Reconnection failed after ${MAX_RECONNECT_ATTEMPTS} attempts.`
  )
}

interface LiveVideoPlayerProps extends React.VideoHTMLAttributes<HTMLVideoElement> {
  videoRef: React.RefObject<HTMLVideoElement | null>
}

export function LiveVideoPlayer({ videoRef, ...props }: LiveVideoPlayerProps) {
  const hlsRef = useRef<Hls | null>(null)
  const [isAtLiveEdge, setIsAtLiveEdge] = useState(true)

  const hlsUrl = useLiveStore(state => state.hlsUrl)
  const status = useLiveStore(state => state.status)
  const errorMessage = useLiveStore(state => state.errorMessage)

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
      // DVR: expose the full recorded history as a seekable timeline
      liveDurationInfinity: false,   // finite growing duration → scrubber works
      backBufferLength: 3600,        // keep 1 h in memory buffer
      liveBackBufferLength: 3600,
      maxBufferLength: 30,
      // Latency: stay 1 segment (~2 s) behind live edge
      liveSyncDurationCount: 1,
      liveMaxLatencyDurationCount: 3,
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

    hls.on(Hls.Events.ERROR, (_evt, data) => {
      logger.error('hls.js error', { type: data.type, details: data.details, fatal: data.fatal })
      if (data.fatal) {
        switch (data.type) {
          case Hls.ErrorTypes.NETWORK_ERROR:
            logger.warn('hls.js fatal network error — attempting recovery')
            hls.startLoad()
            break
          case Hls.ErrorTypes.MEDIA_ERROR:
            logger.warn('hls.js fatal media error — attempting recovery')
            hls.recoverMediaError()
            break
          default:
            useLiveStore.getState().setError(`HLS fatal error: ${data.details}`)
        }
      }
    })

    hlsRef.current = hls

    return () => {
      logger.info('LiveVideoPlayer: destroying hls.js instance')
      hls.destroy()
      hlsRef.current = null
    }
  }, [hlsUrl])

  // ── Duration polling: keep playbackStore in sync with growing playlist ──
  useEffect(() => {
    if (status !== 'running' && status !== 'reconnecting') return

    const interval = setInterval(() => {
      const video = videoRef.current
      if (!video || !isFinite(video.duration) || video.duration <= 0) return

      usePlaybackStore.getState().updateLiveDuration(video.duration)

      const distanceFromEdge = video.duration - video.currentTime
      setIsAtLiveEdge(distanceFromEdge < LIVE_EDGE_THRESHOLD_S)
    }, 1000)

    return () => clearInterval(interval)
  }, [status])

  // ── Backend crash listener ─────────────────────────────────────────────
  useEffect(() => {
    let unlistenFn: (() => void) | null = null
    let cancelled = false

    listen<string>('live-capture-interrupted', event => {
      if (cancelled) return
      logger.warn('Live capture interrupted by backend', { payload: event.payload })
      attemptReconnect(event.payload)
    })
      .then(fn => {
        // Component already unmounted before subscription completed → unsubscribe now.
        if (cancelled) fn()
        else unlistenFn = fn
      })
      .catch(e => logger.error('Failed to subscribe to live-capture-interrupted', { error: e }))

    return () => {
      cancelled = true
      unlistenFn?.()
    }
  }, [])

  // ── Jump to live edge ──────────────────────────────────────────────────
  const jumpToLive = () => {
    const video = videoRef.current
    if (!video) return
    video.currentTime = video.duration
    video.play().catch(() => {})
    setIsAtLiveEdge(true)
  }

  // ── Overlays ──────────────────────────────────────────────────────────
  const showReconnecting = status === 'reconnecting'
  const showConnecting = status === 'starting'
  const showError = status === 'error'
  const showLiveBadge = (status === 'running') && isAtLiveEdge
  const showJumpToLive = (status === 'running') && !isAtLiveEdge

  return (
    <div className="live-player-container w-full h-full relative flex items-center justify-center">
      <video
        ref={videoRef}
        muted
        playsInline
        {...props}
      />

      {/* Connecting */}
      {showConnecting && (
        <div style={overlayStyle}>
          <div style={{ fontSize: 32 }}>⏳</div>
          <span style={{ fontSize: 14 }}>Connecting to stream...</span>
          <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.5)' }}>
            Waiting for FFmpeg to produce first HLS segment
          </span>
        </div>
      )}

      {/* Reconnecting */}
      {showReconnecting && (
        <div style={overlayStyle}>
          <div style={{ fontSize: 32 }}>🔄</div>
          <span style={{ fontSize: 14 }}>Reconnecting...</span>
          <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.5)' }}>
            Stream interrupted — attempting to reconnect
          </span>
        </div>
      )}

      {/* Error */}
      {showError && (
        <div style={{ ...overlayStyle, color: '#ef4444', fontSize: 14, padding: 24, textAlign: 'center' }}>
          {errorMessage || 'Connection lost'}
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
          <div style={{ width: 8, height: 8, borderRadius: '50%', backgroundColor: '#ef4444', boxShadow: '0 0 6px #ef4444' }} />
          <span>LIVE</span>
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
          title="Jump to live edge"
        >
          ▶ LIVE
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
