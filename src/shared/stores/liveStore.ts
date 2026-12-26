import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import type { CaptureSource, FrameIndex } from '@/lib/bindings'
import { toast } from 'sonner'
import i18n from '@/i18n/config'
import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'

/**
 * Status of the live capture session, as the frontend tracks it.
 *
 * Frontend-only: Rust keeps its own `CaptureStatus`, which no command
 * returns, and has no `reconnecting` state. The two are kept in step by the
 * commands' results and the `live-capture-interrupted` / `live-capture-ended`
 * events, not by querying.
 */
export type CaptureStatus =
  | 'idle'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'error'
  | 'reconnecting'

interface LiveState {
  status: CaptureStatus
  /** HLS playlist URL (http://127.0.0.1:PORT/live.m3u8) for hls.js DVR playback */
  hlsUrl: string | null
  /** Path where the recording is being saved on disk */
  recordingPath: string | null
  recordedSeconds: number
  liveIndex: FrameIndex | null
  stopError: string | null
  /** Error message if status is 'error' */
  errorMessage: string | null
  /** Sync delay in seconds (video buffer - currentTime) */
  syncDelay: number
  /** Number of reconnection attempts in the current session */
  reconnectAttempts: number
  /**
   * Original capture source, kept for auto-reconnect.
   * Set alongside setSession when a live session starts.
   */
  captureSource: CaptureSource | null

  // Actions
  setStatus: (status: CaptureStatus) => void
  setSession: (
    hlsUrl: string,
    recordingPath: string,
    fps?: number,
    recordedSeconds?: number
  ) => void
  setCaptureSource: (captureSource: CaptureSource) => void
  setError: (message: string) => void
  setSyncDelay: (delay: number) => void
  incrementReconnectAttempts: () => void
  reset: () => void
}

const initialState = {
  status: 'idle' as CaptureStatus,
  hlsUrl: null,
  recordingPath: null,
  recordedSeconds: 0,
  liveIndex: null,
  stopError: null,
  errorMessage: null,
  syncDelay: 0,
  reconnectAttempts: 0,
  captureSource: null,
}

export const useLiveStore = create<LiveState>()(
  devtools(
    set => ({
      ...initialState,

      setStatus: status => set({ status }, undefined, 'setStatus'),

      setSession: (hlsUrl, recordingPath, fps = 0, recordedSeconds = 0) =>
        set(
          state => ({
            hlsUrl,
            recordingPath,
            recordedSeconds,
            // Keep a single provisional frame scale across reconnects.
            liveIndex: state.liveIndex ?? {
              fps: fps > 0 ? fps : 30,
              count: 0,
              ptsMs: [],
            },
            status: 'running' as const,
            errorMessage: null,
            stopError: null,
            reconnectAttempts: 0,
          }),
          undefined,
          'setSession'
        ),

      setCaptureSource: captureSource =>
        set({ captureSource }, undefined, 'setCaptureSource'),

      setError: message =>
        set(
          {
            status: 'error',
            errorMessage: message,
            // Clear the HLS URL so hls.js does not try to reload a playlist
            // whose backend process has already exited.
            hlsUrl: null,
          },
          undefined,
          'setError'
        ),

      setSyncDelay: delay =>
        set({ syncDelay: delay }, undefined, 'setSyncDelay'),

      incrementReconnectAttempts: () =>
        set(
          state => ({ reconnectAttempts: state.reconnectAttempts + 1 }),
          undefined,
          'incrementReconnectAttempts'
        ),

      reset: () => set(initialState, undefined, 'reset'),
    }),
    {
      name: 'live-store',
    }
  )
)

/**
 * Stop any live capture and clear the local store, asking the backend
 * authoritatively. We used to gate this on the frontend `status` field,
 * but that field goes stale across HMR / window reloads / store resets,
 * leaving FFmpeg writing to disk and holding the camera open forever —
 * the resulting fragmented MP4 never gets a closing `moof`, so WebKit
 * plays it back as "video error 4" on the next project open. The
 * backend `stopLiveCapture` command is idempotent (returns `Ok("")`
 * when nothing is running), so calling it unconditionally is cheap and
 * correct.
 */
export async function confirmLiveCaptureStopped(): Promise<boolean> {
  try {
    const result = await commands.stopLiveCapture()
    if (result.status !== 'ok') {
      logger.warn('Failed to stop live capture gracefully', {
        error: result.error.message,
      })
      useLiveStore.setState({ stopError: result.error.message })
      return false
    }
  } catch (e) {
    logger.warn('stopLiveCapture threw', { error: e })
    useLiveStore.setState({ stopError: String(e) })
    return false
  }
  useLiveStore.getState().reset()
  return true
}

// Coalesce stream-end, user stop and project changes. Keep the recording
// reachable until the native side has confirmed finalization.
let stopping: Promise<boolean> | null = null
export function stopLiveCaptureIfActive(): Promise<boolean> {
  if (stopping) return stopping
  stopping = confirmLiveCaptureStopped()
    .then(stopped => {
      if (!stopped) {
        const failed = useLiveStore.getState()
        toast.error(i18n.t('video.live.stopFailed'), {
          id: 'live-stop-failed',
          description: failed.stopError,
          action: {
            label: i18n.t('about.retry'),
            onClick: () => {
              const current = useLiveStore.getState()
              if (current.stopError && current.liveIndex === failed.liveIndex)
                void stopLiveCaptureIfActive()
            },
          },
        })
      }
      return stopped
    })
    .finally(() => {
      stopping = null
    })
  return stopping
}
