import { useCallback, useEffect, useRef, useState } from 'react'
import Hls from 'hls.js'

import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import type { CameraDevice } from '@/lib/bindings'

/** Debounce so editing a network URL while preview is on doesn't spawn
 *  a fresh FFmpeg child per keystroke. */
const NETWORK_PREVIEW_DEBOUNCE_MS = 600

export interface LivePreviewSource {
  /** Which tab the user is on; preview behaves differently per tab.
   *  `web` has no preview path of its own — the embedded browser shows
   *  the user the source — so the hook treats it as a no-op. */
  tab: 'device' | 'network' | 'web'
  /** When `tab === 'device'`, the currently selected device id (and the
   *  full device list so we can match WebRTC labels). */
  deviceId: string | null
  devices: readonly CameraDevice[]
  /** When `tab === 'network'`, the URL to preview.  Empty string ⇒
   *  preview is disabled regardless of `enabled`. */
  networkUrl: string
}

interface Options {
  /** Caller's "preview toggle" — false ⇒ shut everything down. */
  enabled: boolean
  /** Tracks whether the host dialog is mounted/open.  When the dialog
   *  closes, we must release the camera and kill the backend FFmpeg
   *  immediately — otherwise the camera light stays on. */
  dialogOpen: boolean
  /** Current preview source spec.  Changes drive lifecycle transitions
   *  (switching device, retyping the network URL, flipping tabs). */
  source: LivePreviewSource
}

export interface LivePreview {
  /** Attach to the `<video>` element that should display the preview. */
  videoRef: React.RefObject<HTMLVideoElement | null>
  /** Backend or WebRTC stream is being negotiated. */
  isLoading: boolean
  /** User-actionable error string (camera permission denied, FFmpeg
   *  failed to spin up, etc.).  `null` when idle or healthy. */
  error: string | null
  /** Programmatic teardown.  Idempotent — safe to call from the form
   *  submit handler before navigating away. */
  stop: () => void
}

/**
 * Drives the live-capture preview pipeline for the new-project dialog.
 *
 * Two backends share one `<video>` slot:
 *   - **Device tab** — WebRTC `getUserMedia` against the camera the
 *     user picked.  Label-matches our backend `CameraDevice.name`
 *     against `MediaDeviceInfo.label` since the two ID spaces don't
 *     overlap.  Handles the macOS permission prompt path.
 *   - **Network tab** — backend `start_network_preview` spawns an
 *     FFmpeg → HLS pipeline; hls.js consumes the playlist URL.
 *     Debounced 600 ms so URL keystrokes don't churn FFmpeg.
 *
 * Shutdown paths (in priority order, idempotent):
 *   1. Dialog closes → release camera + kill backend FFmpeg.
 *   2. Tab switches → drop the preview the user no longer cares about.
 *   3. `enabled` flips off → same as above.
 *   4. Source changes (different device, edited URL) → restart cleanly.
 */
export function useLivePreview({
  enabled,
  dialogOpen,
  source,
}: Options): LivePreview {
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const webrtcStreamRef = useRef<MediaStream | null>(null)
  const hlsRef = useRef<Hls | null>(null)
  // Tracks whether the backend FFmpeg preview is running.  When true,
  // stop() calls the backend stop command; otherwise we'd issue spurious
  // stops every effect tick.
  const networkActiveRef = useRef(false)

  const stop = useCallback(() => {
    // 1. WebRTC: stop tracks first so the camera indicator goes off.
    const stream = webrtcStreamRef.current
    if (stream) {
      stream.getTracks().forEach(t => t.stop())
      webrtcStreamRef.current = null
    }
    // 2. hls.js: tear down the player.
    if (hlsRef.current) {
      hlsRef.current.destroy()
      hlsRef.current = null
    }
    // 3. Backend FFmpeg: idempotent stop.
    if (networkActiveRef.current) {
      networkActiveRef.current = false
      commands.stopNetworkPreview().catch(e => {
        logger.warn('stopNetworkPreview threw', { error: e })
      })
    }
    // 4. Detach from <video> so the next start writes a clean state.
    if (videoRef.current) {
      videoRef.current.srcObject = null
      videoRef.current.removeAttribute('src')
      videoRef.current.load()
    }
  }, [])

  // Dialog-close + tab-switch + disable: blanket teardown.  Stays
  // intentionally separate from the start effects so a stop signal can
  // never race a start kick-off — this effect always wins the cleanup.
  useEffect(() => {
    if (!dialogOpen || !enabled) {
      stop()
      setError(null)
    }
  }, [dialogOpen, enabled, stop])

  // Device-tab preview (WebRTC).
  useEffect(() => {
    if (
      !enabled ||
      source.tab !== 'device' ||
      !source.deviceId ||
      !dialogOpen
    ) {
      return
    }

    let cancelled = false

    const start = async () => {
      setIsLoading(true)
      setError(null)
      stop() // release any existing stream before requesting a new one

      const target = source.devices.find(d => d.id === source.deviceId)
      const targetName = target?.name ?? ''

      try {
        // Guard: navigator.mediaDevices requires a secure context.
        // Tauri's custom tauri:// scheme can land here without it.
        if (!navigator.mediaDevices) {
          setError(
            'Camera preview is unavailable — the browser context does not support media devices. Please rebuild the app with HTTP scheme enabled.'
          )
          logger.warn(
            'navigator.mediaDevices is undefined — not a secure context'
          )
          return
        }

        // Need a permission grant before enumerateDevices() returns labels.
        let webrtcDevices = await navigator.mediaDevices.enumerateDevices()
        if (webrtcDevices.every(d => !d.label)) {
          const probe = await navigator.mediaDevices.getUserMedia({
            video: true,
          })
          probe.getTracks().forEach(t => t.stop())
          webrtcDevices = await navigator.mediaDevices.enumerateDevices()
        }

        const match = webrtcDevices.find(
          d =>
            d.kind === 'videoinput' &&
            d.label &&
            (d.label === targetName ||
              d.label.includes(targetName) ||
              targetName.includes(d.label))
        )

        const stream = await navigator.mediaDevices.getUserMedia({
          video: match?.deviceId
            ? { deviceId: { exact: match.deviceId } }
            : true,
        })

        if (cancelled) {
          stream.getTracks().forEach(t => t.stop())
          return
        }

        webrtcStreamRef.current = stream
        if (videoRef.current) {
          videoRef.current.srcObject = stream
        }

        if (!match) {
          logger.warn(
            'Preview started on default camera — no WebRTC label match',
            { targetName }
          )
        }
      } catch (e: unknown) {
        if (cancelled) return
        const err = e as { name?: string; message?: string }
        if (
          err.name === 'NotAllowedError' ||
          err.name === 'PermissionDeniedError'
        ) {
          setError(
            'Camera permission denied. Open System Settings → Privacy & Security → Camera and enable this app, then toggle Preview again.'
          )
        } else if (err.name === 'NotFoundError') {
          setError(
            'Camera not found by the WebView. Try unplugging and reconnecting it, or pick a different device.'
          )
        } else {
          setError(
            `Preview failed: ${err.message ?? err.name ?? 'unknown error'}`
          )
        }
        logger.warn('Preview failed', { error: e })
      } finally {
        if (!cancelled) setIsLoading(false)
      }
    }

    void start()

    return () => {
      cancelled = true
      stop()
    }
  }, [enabled, dialogOpen, source.tab, source.deviceId, source.devices, stop])

  // Network-tab preview (backend FFmpeg → HLS).
  useEffect(() => {
    if (
      !enabled ||
      source.tab !== 'network' ||
      !source.networkUrl.trim() ||
      !dialogOpen
    ) {
      return
    }

    let cancelled = false

    const start = async () => {
      if (cancelled) return
      setIsLoading(true)
      setError(null)
      stop()

      try {
        const result = await commands.startNetworkPreview(
          source.networkUrl.trim()
        )
        if (cancelled) {
          // Effect re-ran during await — the backend already produced
          // a playlist by the time it returned, so we must explicitly
          // stop the FFmpeg child it spawned.
          commands.stopNetworkPreview().catch(stopErr => {
            logger.warn('stopNetworkPreview after cancel threw', {
              error: stopErr,
            })
          })
          return
        }
        if (result.status !== 'ok') {
          throw new Error(result.error.message)
        }
        networkActiveRef.current = true

        const hls = new Hls({
          // Low-latency tuning — the preview should feel live, not VOD.
          lowLatencyMode: true,
          backBufferLength: 4,
          liveSyncDuration: 2,
          liveMaxLatencyDuration: 6,
        })
        hlsRef.current = hls

        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (!data.fatal) return
          logger.warn('hls.js preview fatal error', {
            type: data.type,
            details: data.details,
          })
          setError(
            `Preview playback failed: ${data.details ?? 'unknown error'}`
          )
        })

        hls.loadSource(result.data.hlsUrl)
        if (videoRef.current) {
          hls.attachMedia(videoRef.current)
          videoRef.current.play().catch(() => {
            // Autoplay blocked until user gesture; muted inline playback
            // usually bypasses it but swallow rejection if not.
          })
        }
      } catch (e: unknown) {
        if (cancelled) return
        const msg = e instanceof Error ? e.message : String(e)
        setError(`Preview failed: ${msg}`)
        logger.warn('Network preview failed', { error: e })
      } finally {
        if (!cancelled) setIsLoading(false)
      }
    }

    const timer = setTimeout(start, NETWORK_PREVIEW_DEBOUNCE_MS)

    return () => {
      cancelled = true
      clearTimeout(timer)
      stop()
    }
  }, [enabled, dialogOpen, source.tab, source.networkUrl, stop])

  return { videoRef, isLoading, error, stop }
}
