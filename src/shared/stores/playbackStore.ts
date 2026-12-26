/**
 * Playback Store
 *
 * Global state for video playback using Zustand.
 * This store holds the single source of truth for current frame and playback state.
 */
import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import type { FrameIndex } from '@/lib/bindings'

interface PlaybackState {
  // Video state
  currentFrame: number
  liveTimeMs: number | null
  isPlaying: boolean
  playbackSpeed: number

  // Video info
  duration: number // seconds
  fps: number
  totalFrames: number
  filename: string | null
  frameIndex: FrameIndex | null

  // Loading state
  isVideoLoaded: boolean
  isLoading: boolean

  // Navigation
  seekTrigger: { frame: number; timestamp: number } | null
  /** A request to play or pause, carried out once by the video player. */
  playRequest: { playing: boolean; timestamp: number } | null
  videoRevision: number
}

interface PlaybackActions {
  setCurrentFrame: (frame: number, liveTimeMs?: number) => void
  setPlaying: (playing: boolean) => void
  setPlaybackSpeed: (speed: number) => void
  setVideoInfo: (info: {
    duration: number
    fps: number
    filename: string
    totalFrames?: number
  }) => void
  setLoading: (loading: boolean) => void
  setFrameIndex: (index: FrameIndex | null) => void
  /** Update total duration while a live DVR recording is in progress */
  updateLiveDuration: (duration: number) => void
  seekToFrame: (frame: number) => void
  /** Ask the video player to play or to pause. */
  requestPlayback: (playing: boolean) => void
  stepForward: () => void
  stepBackward: () => void
  refreshVideoSource: () => void
  reset: () => void
}

const initialState: PlaybackState = {
  currentFrame: 0,
  liveTimeMs: null,
  isPlaying: false,
  playbackSpeed: 1.0,
  duration: 0,
  fps: 30,
  totalFrames: 0,
  filename: null,
  frameIndex: null,
  isVideoLoaded: false,
  isLoading: false,
  seekTrigger: null,
  playRequest: null,
  videoRevision: 0,
}

/** A `<video>` with no duration metadata reports `Infinity`; hold 0 instead. */
function finiteDuration(duration: number): number {
  return Number.isFinite(duration) && duration > 0 ? duration : 0
}

/** Frame total from fps math — 0 (unknown) until both inputs are usable. */
function estimatedTotalFrames(duration: number, fps: number): number {
  const total = Math.ceil(finiteDuration(duration) * fps)
  return Number.isFinite(total) && total > 0 ? total : 0
}

export const usePlaybackStore = create<PlaybackState & PlaybackActions>()(
  devtools(
    set => ({
      ...initialState,

      setCurrentFrame: (frame, liveTimeMs) =>
        set(
          { currentFrame: frame, liveTimeMs: liveTimeMs ?? null },
          undefined,
          'setCurrentFrame'
        ),

      setPlaying: playing =>
        set({ isPlaying: playing }, undefined, 'setPlaying'),

      setPlaybackSpeed: speed =>
        set({ playbackSpeed: speed }, undefined, 'setPlaybackSpeed'),

      setVideoInfo: ({ duration, fps, filename, totalFrames }) =>
        set(
          {
            duration: finiteDuration(duration),
            fps,
            filename,
            totalFrames: totalFrames ?? estimatedTotalFrames(duration, fps),
            isVideoLoaded: true,
            isLoading: false,
          },
          undefined,
          'setVideoInfo'
        ),

      setLoading: loading =>
        set({ isLoading: loading }, undefined, 'setLoading'),

      setFrameIndex: frameIndex =>
        set({ frameIndex }, undefined, 'setFrameIndex'),

      updateLiveDuration: duration =>
        set(
          state => ({
            duration: finiteDuration(duration),
            totalFrames: estimatedTotalFrames(duration, state.fps),
          }),
          undefined,
          'updateLiveDuration'
        ),

      // Seeking actions
      seekToFrame: frame =>
        set(
          state => {
            const lastFrame = Math.max(0, state.totalFrames - 1)
            const targetFrame = Math.max(0, Math.min(frame, lastFrame))
            return {
              seekTrigger: {
                frame: targetFrame,
                timestamp: Date.now(), // Force update even if frame is same
              },
              // Optimistically update current frame for UI responsiveness
              currentFrame: targetFrame,
            }
          },
          undefined,
          'seekToFrame'
        ),

      requestPlayback: playing =>
        set(
          { playRequest: { playing, timestamp: Date.now() } },
          undefined,
          'requestPlayback'
        ),

      stepForward: () =>
        set(
          state => {
            const lastFrame = Math.max(0, state.totalFrames - 1)
            const targetFrame = Math.min(state.currentFrame + 1, lastFrame)
            return {
              seekTrigger: {
                frame: targetFrame,
                timestamp: Date.now(),
              },
              currentFrame: targetFrame,
            }
          },
          undefined,
          'stepForward'
        ),

      stepBackward: () =>
        set(
          state => {
            const targetFrame = Math.max(0, state.currentFrame - 1)
            return {
              seekTrigger: {
                frame: targetFrame,
                timestamp: Date.now(),
              },
              currentFrame: targetFrame,
            }
          },
          undefined,
          'stepBackward'
        ),

      refreshVideoSource: () =>
        set(
          state => ({ videoRevision: state.videoRevision + 1 }),
          undefined,
          'refreshVideoSource'
        ),

      reset: () => set(initialState, undefined, 'reset'),
    }),
    { name: 'playback-store' }
  )
)
