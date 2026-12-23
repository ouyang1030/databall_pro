import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { VideoOverlay, type VideoOverlayHandle } from './VideoOverlay'

let resizeCallback: ((entries: ResizeObserverEntry[]) => void) | null = null
let resolutionChange: (() => void) | null = null
let nextRafId = 1
const rafCallbacks = new Map<number, FrameRequestCallback>()
let videoFrameCallback: VideoFrameRequestCallback | null = null

beforeEach(() => {
  resizeCallback = null
  resolutionChange = null
  nextRafId = 1
  rafCallbacks.clear()
  videoFrameCallback = null

  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        resizeCallback = entries => callback(entries, this as ResizeObserver)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn((callback: FrameRequestCallback) => {
      const id = nextRafId++
      rafCallbacks.set(id, callback)
      return id
    })
  )
  vi.stubGlobal(
    'cancelAnimationFrame',
    vi.fn((id: number) => {
      rafCallbacks.delete(id)
    })
  )
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches: true,
      media: '',
      onchange: null,
      addEventListener: (_type: string, listener: () => void) => {
        resolutionChange = listener
      },
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => true,
    }))
  )
  Object.defineProperty(window, 'devicePixelRatio', {
    configurable: true,
    value: 1,
  })
  Object.defineProperties(HTMLVideoElement.prototype, {
    requestVideoFrameCallback: {
      configurable: true,
      value: vi.fn((callback: VideoFrameRequestCallback) => {
        videoFrameCallback = callback
        return 1
      }),
    },
    cancelVideoFrameCallback: {
      configurable: true,
      value: vi.fn(),
    },
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    setTransform: vi.fn(),
    clearRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
})

afterEach(() => {
  cleanup()
  delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>)
    .requestVideoFrameCallback
  delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>)
    .cancelVideoFrameCallback
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function publishSize(width = 640, height = 360) {
  act(() => {
    resizeCallback?.([
      { contentRect: { width, height } } as unknown as ResizeObserverEntry,
    ])
  })
}

function runLatestAnimationFrame() {
  const id = Math.max(...rafCallbacks.keys())
  const callback = rafCallbacks.get(id)
  if (!callback) throw new Error('No animation frame scheduled')
  rafCallbacks.delete(id)
  act(() => callback(performance.now()))
}

describe('VideoOverlay runtime lifecycle', () => {
  it('forwards pointer cancellation and lost capture', () => {
    const onPointerCancel = vi.fn()
    const onLostPointerCapture = vi.fn()
    const { container } = render(
      <VideoOverlay
        interactive
        onPointerCancel={onPointerCancel}
        onLostPointerCapture={onLostPointerCapture}
      />
    )
    const canvas = container.querySelector('canvas')
    expect(canvas).not.toBeNull()
    fireEvent.pointerCancel(canvas!)
    fireEvent.lostPointerCapture(canvas!)
    expect(onPointerCancel).toHaveBeenCalledTimes(1)
    expect(onLostPointerCapture).toHaveBeenCalledTimes(1)
  })

  it('resizes the backing canvas when DPR changes without element resize', () => {
    const { container } = render(<VideoOverlay />)
    publishSize()
    const canvas = container.querySelector('canvas')!
    expect(canvas.width).toBe(640)

    Object.defineProperty(window, 'devicePixelRatio', {
      configurable: true,
      value: 2,
    })
    act(() => resolutionChange?.())
    expect(canvas.width).toBe(1280)
    expect(window.matchMedia).toHaveBeenLastCalledWith('(resolution: 2dppx)')
  })

  it('continues paused rAF only while onFrame reports animation work', () => {
    const stopped = vi.fn(() => false)
    const { rerender } = render(<VideoOverlay onFrame={stopped} />)
    publishSize()
    runLatestAnimationFrame()
    expect(rafCallbacks.size).toBe(0)

    const animating = vi.fn(() => true)
    rerender(<VideoOverlay onFrame={animating} />)
    runLatestAnimationFrame()
    expect(animating).toHaveBeenCalled()
    expect(rafCallbacks.size).toBe(1)
  })

  it('draws a presented VFR frame from rVFC mediaTime, not stale currentTime', () => {
    const onFrame = vi.fn()
    const { container } = render(<VideoOverlay onFrame={onFrame} />)
    publishSize()
    const video = container.querySelector('video')!
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      writable: true,
      value: 0.2,
    })

    fireEvent.play(video)
    expect(videoFrameCallback).not.toBeNull()
    act(() => {
      videoFrameCallback?.(performance.now(), {
        mediaTime: 0.233,
      } as VideoFrameCallbackMetadata)
    })

    expect(onFrame).toHaveBeenLastCalledWith(
      expect.anything(),
      0.233,
      expect.objectContaining({ width: 640, height: 360 })
    )
    expect(onFrame).not.toHaveBeenLastCalledWith(
      expect.anything(),
      0.2,
      expect.anything()
    )
  })

  it('draws a paused video again when its picture arrives after the seek', () => {
    const onFrame = vi.fn(() => false)
    const handle = createRef<VideoOverlayHandle>()
    const { container } = render(
      <VideoOverlay ref={handle} onFrame={onFrame} />
    )
    publishSize()
    fireEvent.seeked(container.querySelector('video')!)
    runLatestAnimationFrame()
    const drawn = onFrame.mock.calls.length
    const pictures = handle.current!.presentedFrames

    act(() => {
      videoFrameCallback?.(performance.now(), {
        mediaTime: 0,
      } as VideoFrameCallbackMetadata)
    })
    runLatestAnimationFrame()
    expect(onFrame).toHaveBeenCalledTimes(drawn + 1)
    expect(handle.current!.presentedFrames).toBe(pictures + 1)
  })
})
