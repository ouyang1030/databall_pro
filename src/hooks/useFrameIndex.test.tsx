import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FrameIndex } from '@/lib/tauri-bindings'
import { frameOfTime } from '@/features/vfx/lib/frameNav'
import { useFrameIndex } from './useFrameIndex'

const { probeFrameRate, buildFrameIndex } = vi.hoisted(() => ({
  probeFrameRate: vi.fn(),
  buildFrameIndex: vi.fn(),
}))
vi.mock('@/lib/tauri-bindings', () => ({
  commands: { probeFrameRate, buildFrameIndex },
}))

/** A constant 25 fps clip: frame n is presented at n × 40 ms. */
const fullIndex = (frames: number): FrameIndex => ({
  fps: 25,
  count: frames,
  ptsMs: Array.from({ length: frames }, (_, n) => n * 40),
})

describe('useFrameIndex', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('numbers frames at the clip rate while the full index is still decoding', async () => {
    // The full decode of a match takes minutes; the rate is known at once.
    let finishDecode: (index: FrameIndex) => void = () => undefined
    probeFrameRate.mockResolvedValue({ status: 'ok', data: 25 })
    buildFrameIndex.mockReturnValue(
      new Promise(resolve => {
        finishDecode = index => resolve({ status: 'ok', data: index })
      })
    )

    const { result } = renderHook(() =>
      useFrameIndex('/project', '/project/match.mp4')
    )
    await waitFor(() => expect(result.current).not.toBeNull())

    // Ten minutes in is frame 15,000 of a 25 fps clip — before the index
    // lands and after it. A tag made meanwhile must not move when it does.
    const whileDecoding = frameOfTime(result.current, 600)
    expect(whileDecoding).toBe(15_000)

    finishDecode(fullIndex(20_000))
    await waitFor(() => expect(result.current?.ptsMs.length).toBe(20_000))
    expect(frameOfTime(result.current, 600)).toBe(whileDecoding)
  })

  it('keeps the full index when the rate answer arrives after it', async () => {
    let answerRate: (fps: number) => void = () => undefined
    probeFrameRate.mockReturnValue(
      new Promise(resolve => {
        answerRate = fps => resolve({ status: 'ok', data: fps })
      })
    )
    buildFrameIndex.mockResolvedValue({ status: 'ok', data: fullIndex(100) })

    const { result } = renderHook(() =>
      useFrameIndex('/project', '/project/clip.mp4')
    )
    await waitFor(() => expect(result.current?.ptsMs.length).toBe(100))
    answerRate(25)
    await Promise.resolve()
    expect(result.current?.ptsMs.length).toBe(100)
  })

  it('stays on the fallback when the rate is unknown', async () => {
    probeFrameRate.mockResolvedValue({ status: 'ok', data: 0 })
    buildFrameIndex.mockReturnValue(new Promise(() => undefined))

    const { result } = renderHook(() =>
      useFrameIndex('/project', '/project/clip.mp4')
    )
    await waitFor(() => expect(probeFrameRate).toHaveBeenCalled())
    await Promise.resolve()
    expect(result.current).toBeNull()
  })
})
