import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { FrameIndex } from '@/lib/bindings'
import { VideoPlaybackBar } from './VideoPlaybackBar'

describe('VideoPlaybackBar frame stepping', () => {
  it('moves to the exact neighbouring PTS frame rather than a fixed time jump', () => {
    const video = document.createElement('video')
    Object.defineProperties(video, {
      duration: { configurable: true, value: 1 },
      currentTime: { configurable: true, writable: true, value: 0.041 },
      paused: { configurable: true, value: false },
      pause: { configurable: true, value: vi.fn() },
    })
    const frameIndex: FrameIndex = {
      fps: 25,
      count: 4,
      ptsMs: [0, 40, 80, 120],
    }

    render(<VideoPlaybackBar video={video} frameIndex={frameIndex} />)
    fireEvent.click(screen.getByRole('button', { name: 'Next frame' }))

    expect(video.pause).toHaveBeenCalled()
    expect(video.currentTime).toBeCloseTo(0.082)
  })
})
