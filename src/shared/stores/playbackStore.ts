/**
 * Playback Store
 *
 * Global state for video playback using Zustand.
 * This store holds the single source of truth for current frame and playback state.
 */
import { create } from 'zustand'
import { devtools } from 'zustand/middleware'

interface PlaybackState {
  // Video state
  currentFrame: number
  isPlaying: boolean
  playbackSpeed: number

  // Video info
  duration: number // seconds
  fps: number
  totalFrames: number
  filename: string | null

  // Loading state
  isVideoLoaded: boolean
  isLoading: boolean

  // Navigation
  seekTrigger: { frame: number; timestamp: number } | null
}

interface PlaybackActions {
  setCurrentFrame: (frame: number) => void
  setPlaying: (playing: boolean) => void
  setPlaybackSpeed: (speed: number) => void
  setVideoInfo: (info: {
    duration: number
    fps: number
    filename: string
  }) => void
  setLoading: (loading: boolean) => void
  /** Update total duration while a live DVR recording is in progress */
  updateLiveDuration: (duration: number) => void
  seekToFrame: (frame: number) => void
  stepForward: () => void
  stepBackward: () => void
  reset: () => void
}

const initialState: PlaybackState = {
  currentFrame: 0,
  isPlaying: false,
  playbackSpeed: 1.0,
  duration: 0,
  fps: 25,
  totalFrames: 0,
  filename: null,
  isVideoLoaded: false,
  isLoading: false,
  seekTrigger: null,
}

export const usePlaybackStore = create<PlaybackState & PlaybackActions>()(
  devtools(
    set => ({
      ...initialState,

      setCurrentFrame: frame =>
        set({ currentFrame: frame }, undefined, 'setCurrentFrame'),

      setPlaying: playing =>
        set({ isPlaying: playing }, undefined, 'setPlaying'),

      setPlaybackSpeed: speed =>
        set({ playbackSpeed: speed }, undefined, 'setPlaybackSpeed'),

      setVideoInfo: ({ duration, fps, filename }) =>
        set(
          {
            duration,
            fps,
            filename,
            totalFrames: Math.floor(duration * fps),
            isVideoLoaded: true,
            isLoading: false,
          },
          undefined,
          'setVideoInfo'
        ),

      setLoading: loading =>
        set({ isLoading: loading }, undefined, 'setLoading'),

      updateLiveDuration: duration =>
        set(
          state => ({
            duration,
            totalFrames: Math.floor(duration * state.fps),
          }),
          undefined,
          'updateLiveDuration'
        ),

      // Seeking actions
      seekToFrame: frame =>
        set(
          state => {
            const targetFrame = Math.max(0, Math.min(frame, state.totalFrames))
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

      stepForward: () =>
        set(
          state => {
            const targetFrame = Math.min(
              state.currentFrame + 1,
              state.totalFrames
            )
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

      reset: () => set(initialState, undefined, 'reset'),
    }),
    { name: 'playback-store' }
  )
)
