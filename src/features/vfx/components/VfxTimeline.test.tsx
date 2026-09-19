import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { ArrowEffect } from '../types'
import type { FrameIndex } from '@/lib/bindings'
import { scrollDrawingDotIntoView } from '../lib/timelineDrawingDots'
import { TIMELINE_LEADING_GUTTER_PX, VfxTimeline } from './VfxTimeline'

describe('VfxTimeline frame-zero gutter', () => {
  it('shows only implemented Objects and AI Tracking modes', () => {
    render(<VfxTimeline video={null} effects={[]} />)

    expect(screen.getByRole('tab', { name: /Objects/ })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'AI Tracking' })).toBeInTheDocument()
    expect(
      screen.queryByRole('tab', { name: 'Keying' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('tab', { name: 'Appearance' })
    ).not.toBeInTheDocument()
    expect(screen.queryByText('Coming soon')).not.toBeInTheDocument()
  })

  it('places the zero-time surface far enough right for a centred dot', () => {
    const video = document.createElement('video')
    Object.defineProperty(video, 'duration', {
      configurable: true,
      value: 10,
    })
    const effect: ArrowEffect = {
      id: 'at-zero',
      kind: 'arrow',
      start: [0.1, 0.2],
      end: [0.4, 0.2],
      color: '#fff',
      width: 3,
      startMs: 0,
    }

    const { container } = render(
      <VfxTimeline video={video} effects={[effect]} />
    )

    expect(container.querySelector('[data-timeline-time-surface]')).toHaveStyle(
      {
        left: `${TIMELINE_LEADING_GUTTER_PX}px`,
      }
    )
    expect(container.querySelector('[data-drawing-dot-ms="0"]')).toHaveStyle({
      left: '0px',
    })
    expect(TIMELINE_LEADING_GUTTER_PX).toBe(6)
  })

  it('jumps to adjacent drawing dots without changing zoom', () => {
    const video = document.createElement('video')
    Object.defineProperties(video, {
      duration: { configurable: true, value: 10 },
      currentTime: { configurable: true, writable: true, value: 2 },
      pause: { configurable: true, value: vi.fn() },
    })
    const effectAt = (id: string, startMs: number): ArrowEffect => ({
      id,
      kind: 'arrow',
      start: [0.1, 0.2],
      end: [0.4, 0.2],
      color: '#fff',
      width: 3,
      startMs,
    })

    render(
      <VfxTimeline
        video={video}
        effects={[effectAt('previous', 1000), effectAt('next', 3000)]}
      />
    )

    const previous = screen.getByRole('button', {
      name: 'Previous drawing marker',
    })
    const next = screen.getByRole('button', {
      name: 'Next drawing marker',
    })
    expect(previous).toBeEnabled()
    expect(next).toBeEnabled()
    expect(previous).toHaveClass('h-7', 'w-7')
    expect(next).toHaveClass('h-7', 'w-7')
    expect(screen.getByText('20 px/s')).toBeInTheDocument()

    fireEvent.click(next)
    expect(video.pause).toHaveBeenCalled()
    expect(video.currentTime).toBeCloseTo(3.002)
    expect(screen.getByText('20 px/s')).toBeInTheDocument()
  })

  it('disables marker navigation at the corresponding boundaries', () => {
    const video = document.createElement('video')
    Object.defineProperties(video, {
      duration: { configurable: true, value: 10 },
      currentTime: { configurable: true, writable: true, value: 0 },
    })
    const effect: ArrowEffect = {
      id: 'future',
      kind: 'arrow',
      start: [0.1, 0.2],
      end: [0.4, 0.2],
      color: '#fff',
      width: 3,
      startMs: 3000,
    }

    render(<VfxTimeline video={video} effects={[effect]} />)

    expect(
      screen.getByRole('button', { name: 'Previous drawing marker' })
    ).toBeDisabled()
    expect(
      screen.getByRole('button', { name: 'Next drawing marker' })
    ).toBeEnabled()
  })

  it('centres an off-screen target marker without changing zoom state', () => {
    const scroller = {
      clientWidth: 100,
      scrollLeft: 0,
      scrollWidth: 500,
    }

    scrollDrawingDotIntoView(scroller, 320)

    expect(scroller.scrollLeft).toBe(270)
    expect(scroller.clientWidth).toBe(100)
  })

  it('uses the shared PTS index for adjacent-frame keyboard stepping', () => {
    const video = document.createElement('video')
    Object.defineProperties(video, {
      duration: { configurable: true, value: 1 },
      currentTime: { configurable: true, writable: true, value: 0.041 },
      pause: { configurable: true, value: vi.fn() },
    })
    const frameIndex: FrameIndex = {
      fps: 25,
      count: 4,
      ptsMs: [0, 40, 80, 120],
    }
    render(<VfxTimeline video={video} effects={[]} frameIndex={frameIndex} />)

    fireEvent.keyDown(window, { key: 'ArrowRight' })

    expect(video.pause).toHaveBeenCalled()
    expect(video.currentTime).toBeCloseTo(0.082)
  })
})
