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

  describe('initFromProject', () => {
    it('restores sync offset from project (small normalized offset)', () => {
      const { result } = renderHook(() => useTrackingStore())

      // Simulate a project where sync offset was saved as 500ms
      act(() => {
        result.current.initFromProject({ syncOffsetMs: 500, driftRate: 1.0 })
      })

      // 500ms = 0.5s
      expect(result.current.syncOffset).toBeCloseTo(0.5)
      expect(result.current.driftRate).toBe(1.0)
    })

    it('restores sync offset with drift rate', () => {
      const { result } = renderHook(() => useTrackingStore())

      act(() => {
        result.current.initFromProject({ syncOffsetMs: 1000, driftRate: 1.002 })
      })

      expect(result.current.syncOffset).toBeCloseTo(1.0)
      expect(result.current.driftRate).toBeCloseTo(1.002)
    })

    it('defaults to 0 offset when syncOffsetMs is undefined', () => {
      const { result } = renderHook(() => useTrackingStore())

      act(() => {
        result.current.initFromProject({
          syncOffsetMs: undefined as unknown as number,
          driftRate: 1.0,
        })
      })

      expect(result.current.syncOffset).toBe(0)
    })

    it('getFrameAtTime works after initFromProject with normalized data', () => {
      // Simulate normalized tracking data (starts at 0, not Unix epoch)
      const normalizedFrames: TrackingFrame[] = [
        { frameId: 0, timestamp: 0.0, players: [], ball: null },
        { frameId: 1, timestamp: 0.04, players: [], ball: null },
        { frameId: 2, timestamp: 0.08, players: [], ball: null },
      ]

      const { result } = renderHook(() => useTrackingStore())

      act(() => {
        useTrackingStore.setState({
          frames: normalizedFrames,
          hasData: true,
        })
        // Sync offset 0.5s means video t=0 maps to data t=0.5
        // But our data starts at 0, so video needs negative offset
        // to see the data start: offset = 0 means video 0 → data 0
        result.current.initFromProject({ syncOffsetMs: 0, driftRate: 1.0 })
      })

      // Video at 0s → data at 0s → should find first frame
      const frame = result.current.getFrameAtTime(0.0)
      expect(frame).not.toBeNull()
      expect(frame?.timestamp).toBeCloseTo(0.0, 1)
    })
  })
})
