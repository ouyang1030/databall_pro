import { describe, it, expect, beforeEach } from 'vitest'
import { usePlaybackStore } from './playbackStore'

describe('playbackStore', () => {
  beforeEach(() => {
    usePlaybackStore.getState().reset()
  })

  describe('initial state', () => {
    it('has correct initial values', () => {
      const state = usePlaybackStore.getState()
      expect(state.currentFrame).toBe(0)
      expect(state.isPlaying).toBe(false)
      expect(state.playbackSpeed).toBe(1.0)
      expect(state.duration).toBe(0)
      expect(state.fps).toBe(30)
      expect(state.frameIndex).toBeNull()
      expect(state.isVideoLoaded).toBe(false)
    })
  })

  describe('setCurrentFrame', () => {
    it('updates currentFrame', () => {
      usePlaybackStore.getState().setCurrentFrame(100)
      expect(usePlaybackStore.getState().currentFrame).toBe(100)
    })
  })

  describe('setPlaying', () => {
    it('toggles isPlaying', () => {
      usePlaybackStore.getState().setPlaying(true)
      expect(usePlaybackStore.getState().isPlaying).toBe(true)

      usePlaybackStore.getState().setPlaying(false)
      expect(usePlaybackStore.getState().isPlaying).toBe(false)
    })
  })

  describe('setPlaybackSpeed', () => {
    it('updates playbackSpeed', () => {
      usePlaybackStore.getState().setPlaybackSpeed(0.5)
      expect(usePlaybackStore.getState().playbackSpeed).toBe(0.5)

      usePlaybackStore.getState().setPlaybackSpeed(2.0)
      expect(usePlaybackStore.getState().playbackSpeed).toBe(2.0)
    })
  })

  describe('setVideoInfo', () => {
    it('sets video info and calculates totalFrames', () => {
      usePlaybackStore.getState().setVideoInfo({
        duration: 5400, // 90 minutes
        fps: 25,
        filename: 'test-video.mp4',
      })

      const state = usePlaybackStore.getState()
      expect(state.duration).toBe(5400)
      expect(state.fps).toBe(25)
      expect(state.filename).toBe('test-video.mp4')
      expect(state.totalFrames).toBe(135000)
      expect(state.isVideoLoaded).toBe(true)
    })

    it('holds an unknown total for a video that reports no duration', () => {
      // A recorder-written WebM: `<video>.duration` is Infinity.
      usePlaybackStore.getState().setVideoInfo({
        duration: Infinity,
        fps: 25,
        filename: 'recording.webm',
      })

      const state = usePlaybackStore.getState()
      expect(state.duration).toBe(0)
      expect(state.totalFrames).toBe(0)

      // Stepping must stay on a real frame number, not run off to Infinity.
      usePlaybackStore.getState().stepForward()
      expect(usePlaybackStore.getState().currentFrame).toBe(0)
    })

    it('takes the frame total from the index once it is known', () => {
      usePlaybackStore.getState().setVideoInfo({
        duration: 0.32,
        fps: 25,
        filename: 'recording.webm',
        totalFrames: 8,
      })
      expect(usePlaybackStore.getState().totalFrames).toBe(8)
    })
  })

  describe('setLoading', () => {
    it('updates isLoading', () => {
      usePlaybackStore.getState().setLoading(true)
      expect(usePlaybackStore.getState().isLoading).toBe(true)
    })
  })

  it('stores and clears the active presentation timestamp index', () => {
    const index = { fps: 25, count: 3, ptsMs: [0, 40, 100] }
    usePlaybackStore.getState().setFrameIndex(index)
    expect(usePlaybackStore.getState().frameIndex).toEqual(index)

    usePlaybackStore.getState().reset()
    expect(usePlaybackStore.getState().frameIndex).toBeNull()
  })

  describe('navigation actions', () => {
    beforeEach(() => {
      // Setup video info for navigation tests
      usePlaybackStore.getState().setVideoInfo({
        duration: 100, // 2500 frames at 25fps
        fps: 25,
        filename: 'test.mp4',
      })
    })

    describe('seekToFrame', () => {
      it('updates seekTrigger and currentFrame', () => {
        usePlaybackStore.getState().seekToFrame(500)

        const state = usePlaybackStore.getState()
        expect(state.currentFrame).toBe(500)
        expect(state.seekTrigger).toEqual({
          frame: 500,
          timestamp: expect.any(Number),
        })
      })

      it('clamps to bounds', () => {
        // Upper bound
        usePlaybackStore.getState().seekToFrame(10000)
        expect(usePlaybackStore.getState().currentFrame).toBe(2499)

        // Lower bound
        usePlaybackStore.getState().seekToFrame(-10)
        expect(usePlaybackStore.getState().currentFrame).toBe(0)
      })
    })

    describe('stepForward', () => {
      it('increments frame', () => {
        usePlaybackStore.getState().seekToFrame(100)
        usePlaybackStore.getState().stepForward()

        expect(usePlaybackStore.getState().currentFrame).toBe(101)
        expect(usePlaybackStore.getState().seekTrigger?.frame).toBe(101)
      })

      it('respects end of video', () => {
        usePlaybackStore.getState().seekToFrame(2499)
        usePlaybackStore.getState().stepForward()

        expect(usePlaybackStore.getState().currentFrame).toBe(2499)
      })
    })

    describe('stepBackward', () => {
      it('decrements frame', () => {
        usePlaybackStore.getState().seekToFrame(100)
        usePlaybackStore.getState().stepBackward()

        expect(usePlaybackStore.getState().currentFrame).toBe(99)
        expect(usePlaybackStore.getState().seekTrigger?.frame).toBe(99)
      })

      it('respects start of video', () => {
        usePlaybackStore.getState().seekToFrame(0)
        usePlaybackStore.getState().stepBackward()

        expect(usePlaybackStore.getState().currentFrame).toBe(0)
      })
    })
  })

  describe('reset', () => {
    it('resets to initial state', () => {
      // Set some values
      usePlaybackStore.getState().setCurrentFrame(500)
      usePlaybackStore.getState().setPlaying(true)
      usePlaybackStore.getState().setVideoInfo({
        duration: 100,
        fps: 30,
        filename: 'video.mp4',
      })

      // Reset
      usePlaybackStore.getState().reset()

      // Verify initial state
      const state = usePlaybackStore.getState()
      expect(state.currentFrame).toBe(0)
      expect(state.isPlaying).toBe(false)
      expect(state.isVideoLoaded).toBe(false)
    })
  })

  it('increments the video revision when an in-place replacement is published', () => {
    expect(usePlaybackStore.getState().videoRevision).toBe(0)
    usePlaybackStore.getState().refreshVideoSource()
    expect(usePlaybackStore.getState().videoRevision).toBe(1)
  })
})
