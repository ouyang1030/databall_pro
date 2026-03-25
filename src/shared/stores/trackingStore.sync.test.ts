import { act, renderHook } from '@testing-library/react'
import { useTrackingStore } from './trackingStore'
import { vi, describe, it, expect, beforeEach } from 'vitest'
import type { TrackingFrame } from '@/shared/types'

// Mock Bindings (both direct and via shared/types)
vi.mock('@/lib/bindings', () => ({
  commands: {
    updateProjectSyncOffset: vi.fn().mockResolvedValue({}),
    loadTrackingData: vi.fn(),
    detectDataGaps: vi.fn().mockResolvedValue({ status: 'ok', data: [] }),
  },
}))

vi.mock('@/shared/types', async importOriginal => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  const actual = await importOriginal<typeof import('@/shared/types')>()
  return {
    ...actual,
    commands: {
      updateProjectSyncOffset: vi.fn().mockResolvedValue({}),
      loadTrackingData: vi.fn(),
      detectDataGaps: vi.fn().mockResolvedValue({ status: 'ok', data: [] }),
    },
  }
})

// Mock Project Store
vi.mock('./projectStore', () => ({
  useProjectStore: {
    getState: () => ({
      currentProject: {
        id: 'test-project',
        projectDir: '/tmp/test',
        syncOffsetMs: 0,
      },
    }),
  },
}))

// Mock Data
const MOCK_FRAMES: TrackingFrame[] = [
  { frameId: 0, timestamp: 10.0, players: [], ball: null }, // Frame 0: 10.0s
  { frameId: 1, timestamp: 10.1, players: [], ball: null }, // Frame 1: 10.1s
  { frameId: 2, timestamp: 10.2, players: [], ball: null }, // Frame 2: 10.2s
]

describe('TrackingStore Sync Logic', () => {
  beforeEach(() => {
    useTrackingStore.setState({
      frames: MOCK_FRAMES,
      hasData: true,
      syncOffset: 0,
      driftRate: 1.0,
    })
  })

  it('calculates frame at time with 0 offset', () => {
    const { result } = renderHook(() => useTrackingStore())

    // Video Time 10.0 -> Data Time 10.0 (Match Frame 0)
    let frame = result.current.getFrameAtTime(10.0)
    expect(frame?.timestamp).toBeCloseTo(10.0)

    // Video Time 10.05 -> Interpolated Frame
    frame = result.current.getFrameAtTime(10.05)
    // Interpolation returns a frame with the EXACT timestamp requested
    expect(frame?.timestamp).toBeCloseTo(10.05)
  })

  it('calculates frame at time with Offset', () => {
    const { result } = renderHook(() => useTrackingStore())

    // Set Offset = -5.0s
    // T_data = T_video + Offset
    // If Video = 15.0, T_data = 15.0 + (-5.0) = 10.0
    act(() => {
      result.current.setSyncOffset(-5.0)
    })

    const frame = result.current.getFrameAtTime(15.0)
    expect(frame?.timestamp).toBeCloseTo(10.0)
  })

  it('alignToCurrentVideoTime (Scene A - Default)', () => {
    const { result } = renderHook(() => useTrackingStore())

    // Scenario: Video is at 5.0s. We want this to match Start of Data (10.0s).
    // New Offset = T_data (10.0) - T_video (5.0) = 5.0

    act(() => {
      result.current.alignToCurrentVideoTime(5.0)
    })

    expect(result.current.syncOffset).toBeCloseTo(5.0)

    // Verification: passing 5.0 should return Frame 0 (10.0)
    // T_data = 5.0 + 5.0 = 10.0
    const frame = result.current.getFrameAtTime(5.0)
    expect(frame?.timestamp).toBeCloseTo(10.0)
  })

  it('alignToCurrentVideoTime (Scene B - Explicit Target)', () => {
    const { result } = renderHook(() => useTrackingStore())

    // Scenario: Video is at 20.0s. We want this to match Data Time 10.0s.
    // New Offset = 10.0 - 20.0 = -10.0

    act(() => {
      result.current.alignToCurrentVideoTime(20.0, 10.0)
    })

    expect(result.current.syncOffset).toBeCloseTo(-10.0)
  })

  it('handles drift rate', () => {
    const { result } = renderHook(() => useTrackingStore())

    // Set drift to 0.5 (Data runs half speed of video? Or Video runs half speed?
    // Formula: T_data = (T_video * drift) + offset

    act(() => {
      result.current.setDriftRate(2.0)
      result.current.setSyncOffset(0)
    })

    // Video 5.0 -> Data 10.0
    const frame = result.current.getFrameAtTime(5.0)
    expect(frame?.timestamp).toBeCloseTo(10.0)
  })
})
