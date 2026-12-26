import { act, renderHook } from '@testing-library/react'
import { TRACKING_WINDOW_SEC, useTrackingStore } from './trackingStore'
import { vi, describe, it, expect, beforeEach } from 'vitest'
import { commands, type TrackingFrame } from '@/shared/types'
import type {
  Annotation,
  TrackingFrame as BindingTrackingFrame,
} from '@/lib/bindings'
import { emit } from '@tauri-apps/api/event'
import { toast } from 'sonner'
import { useAnnotationStore } from './annotationStore'

const savedProject = vi.hoisted(() => ({
  id: 'test-project',
  name: 'Test',
  videoPath: '/tmp/test/video.mp4',
  projectDir: '/tmp/test',
  schemePath: null,
  syncOffsetMs: 0,
  driftRate: 1,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
  lastVideoTime: 0,
  lastZoom: 20,
  author: null,
  description: null,
  keywords: null,
  trackingEpoch: 0,
}))

// Mock Bindings (both direct and via shared/types)
vi.mock('@/lib/bindings', () => ({
  commands: {
    updateProjectSyncOffset: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: savedProject }),
    importProviderBundle: vi.fn(),
    loadTrackingExtent: vi.fn(),
    loadTrackingWindow: vi.fn(),
    logTrackingDiagnostics: vi.fn().mockResolvedValue({
      status: 'ok',
      data: null,
    }),
    loadTrackedPlayers: vi.fn(),
    loadTrackedGoalkeepers: vi.fn(),
    loadActiveProviderAnalysisData: vi.fn(),
    hasUnreadablePrePipelineTracking: vi.fn().mockResolvedValue({
      status: 'ok',
      data: false,
    }),
    detectDataGaps: vi.fn().mockResolvedValue({ status: 'ok', data: [] }),
  },
}))

vi.mock('@/shared/types', async importOriginal => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  const actual = await importOriginal<typeof import('@/shared/types')>()
  return {
    ...actual,
    commands: {
      updateProjectSyncOffset: vi
        .fn()
        .mockResolvedValue({ status: 'ok', data: savedProject }),
      importProviderBundle: vi.fn(),
      loadTrackingExtent: vi.fn(),
      loadTrackingWindow: vi.fn(),
      logTrackingDiagnostics: vi.fn().mockResolvedValue({
        status: 'ok',
        data: null,
      }),
      loadTrackedPlayers: vi.fn(),
      loadTrackedGoalkeepers: vi.fn(),
      loadActiveProviderAnalysisData: vi.fn(),
      hasUnreadablePrePipelineTracking: vi.fn().mockResolvedValue({
        status: 'ok',
        data: false,
      }),
      detectDataGaps: vi.fn().mockResolvedValue({ status: 'ok', data: [] }),
    },
  }
})

// Mock Project Store
// Mutable mock state so tests can exercise per-project flip persistence.
const mockProject = vi.hoisted(() => ({
  state: {
    currentProject: {
      id: 'test-project',
      projectDir: '/tmp/test',
      syncOffsetMs: 0,
      driftRate: 1,
    },
    pitchFlippedByProject: {} as Record<string, boolean>,
    setProjectPitchFlipped: vi.fn((dir: string, flipped: boolean) => {
      mockProject.state.pitchFlippedByProject[dir] = flipped
    }),
    setCurrentProject: vi.fn(),
  },
}))

vi.mock('./projectStore', () => ({
  captureProjectGuard: () => {
    const id = mockProject.state.currentProject.id
    return () => mockProject.state.currentProject.id === id
  },
  useProjectStore: { getState: () => mockProject.state },
}))

// Mock Data
const MOCK_FRAMES: TrackingFrame[] = [
  { frameId: 0, timestamp: 10.0, players: [], ball: null }, // Frame 0: 10.0s
  { frameId: 1, timestamp: 10.1, players: [], ball: null }, // Frame 1: 10.1s
  { frameId: 2, timestamp: 10.2, players: [], ball: null }, // Frame 2: 10.2s
]

describe('TrackingStore Sync Logic', () => {
  beforeEach(() => {
    mockProject.state.currentProject.id = 'test-project'
    useTrackingStore.setState({
      frames: MOCK_FRAMES,
      extent: { startTimestamp: 10.0, endTimestamp: 10.2, frameCount: 3 },
      residentWindows: [0],
      hasData: true,
      hasImportedTrackingData: true,
      syncOffset: 0,
      driftRate: 1.0,
    })
    vi.mocked(commands.loadTrackingExtent).mockReset()
    vi.mocked(commands.loadTrackingWindow).mockReset()
    vi.mocked(commands.loadTrackedPlayers).mockReset()
    vi.mocked(commands.loadTrackedGoalkeepers).mockReset()
    vi.mocked(commands.loadActiveProviderAnalysisData).mockReset()
    vi.mocked(commands.loadActiveProviderAnalysisData).mockResolvedValue({
      status: 'ok',
      data: null,
    })
    vi.mocked(commands.loadTrackedPlayers).mockResolvedValue({
      status: 'ok',
      data: [],
    })
    vi.mocked(commands.loadTrackedGoalkeepers).mockResolvedValue({
      status: 'ok',
      data: { homePlayerId: null, awayPlayerId: null },
    })
    vi.mocked(commands.loadTrackingWindow).mockResolvedValue({
      status: 'ok',
      data: {
        frames: MOCK_FRAMES as unknown as BindingTrackingFrame[],
        requestedStart: 0,
        requestedEnd: 60,
        extent: null,
      },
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

  it('rejects invalid clock rates without changing the last valid value', () => {
    const { setDriftRate } = useTrackingStore.getState()
    setDriftRate(0.001)
    for (const rate of [0, -0.001, NaN, Infinity]) {
      setDriftRate(rate)
      expect(useTrackingStore.getState().driftRate).toBe(0.001)
    }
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

  it('handles pitchFlipped state and toggling', () => {
    const { result } = renderHook(() => useTrackingStore())

    // Initial state
    expect(result.current.pitchFlipped).toBe(false)

    act(() => {
      result.current.setPitchFlipped(true)
    })
    expect(result.current.pitchFlipped).toBe(true)

    // Reset should revert it to false
    act(() => {
      result.current.reset()
    })
    expect(result.current.pitchFlipped).toBe(false)
  })

  it('persists the flip per project on toggle', () => {
    mockProject.state.pitchFlippedByProject = {}
    const { result } = renderHook(() => useTrackingStore())

    act(() => {
      result.current.setPitchFlipped(true)
    })

    expect(mockProject.state.setProjectPitchFlipped).toHaveBeenCalledWith(
      '/tmp/test',
      true
    )
    expect(mockProject.state.pitchFlippedByProject['/tmp/test']).toBe(true)
  })

  it('restores the per-project flip on initFromProject', () => {
    mockProject.state.pitchFlippedByProject = { '/tmp/test': true }
    const { result } = renderHook(() => useTrackingStore())

    // A different (or unknown) project keeps the default orientation.
    act(() => {
      result.current.initFromProject({
        syncOffsetMs: 0,
        driftRate: 1,
        projectDir: '/tmp/other',
      })
    })
    expect(result.current.pitchFlipped).toBe(false)

    // The saved project restores its stored flip.
    act(() => {
      result.current.initFromProject({
        syncOffsetMs: 0,
        driftRate: 1,
        projectDir: '/tmp/test',
      })
    })
    expect(result.current.pitchFlipped).toBe(true)
  })

  it('handles showConvexHull state and toggling', () => {
    const { result } = renderHook(() => useTrackingStore())

    // Initial state
    expect(result.current.showConvexHull).toBe(false)

    act(() => {
      result.current.setShowConvexHull(true)
    })
    expect(result.current.showConvexHull).toBe(true)

    // Reset should revert it to false
    act(() => {
      result.current.reset()
    })
    expect(result.current.showConvexHull).toBe(false)
  })

  it('handles showVoronoi state and toggling', () => {
    const { result } = renderHook(() => useTrackingStore())

    // Initial state
    expect(result.current.showVoronoi).toBe(false)

    act(() => {
      result.current.setShowVoronoi(true)
    })
    expect(result.current.showVoronoi).toBe(true)

    // Reset should revert it to false
    act(() => {
      result.current.reset()
    })
    expect(result.current.showVoronoi).toBe(false)
  })

  it('handles showTrails state and toggling', () => {
    const { result } = renderHook(() => useTrackingStore())

    // Initial state
    expect(result.current.showTrails).toBe(false)

    act(() => {
      result.current.setShowTrails(true)
    })
    expect(result.current.showTrails).toBe(true)

    // Reset should revert it to false
    act(() => {
      result.current.reset()
    })
    expect(result.current.showTrails).toBe(false)
  })

  describe('initFromProject', () => {
    it('restores sync offset from project (small normalized offset)', () => {
      const { result } = renderHook(() => useTrackingStore())

      // Simulate a project where sync offset was saved as 500ms
      act(() => {
        result.current.initFromProject({
          syncOffsetMs: 500,
          driftRate: 1.0,
          projectDir: '/tmp/test-project',
        })
      })

      // 500ms = 0.5s
      expect(result.current.syncOffset).toBeCloseTo(0.5)
      expect(result.current.driftRate).toBe(1.0)
    })

    it('restores sync offset with drift rate', () => {
      const { result } = renderHook(() => useTrackingStore())

      act(() => {
        result.current.initFromProject({
          syncOffsetMs: 1000,
          driftRate: 1.002,
          projectDir: '/tmp/test-project',
        })
      })

      expect(result.current.syncOffset).toBeCloseTo(1.0)
      expect(result.current.driftRate).toBeCloseTo(1.002)
    })

    it('restores an explicit zero offset', () => {
      const { result } = renderHook(() => useTrackingStore())

      act(() => {
        result.current.initFromProject({
          syncOffsetMs: 0,
          driftRate: 1.0,
          projectDir: '/tmp/test-project',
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
          hasImportedTrackingData: true,
        })
        // Sync offset 0.5s means video t=0 maps to data t=0.5
        // But our data starts at 0, so video needs negative offset
        // to see the data start: offset = 0 means video 0 → data 0
        result.current.initFromProject({
          syncOffsetMs: 0,
          driftRate: 1.0,
          projectDir: '/tmp/test-project',
        })
      })

      // Video at 0s → data at 0s → should find first frame
      const frame = result.current.getFrameAtTime(0.0)
      expect(frame).not.toBeNull()
      expect(frame?.timestamp).toBeCloseTo(0.0, 1)
    })
  })

  describe('provider tracking data flags', () => {
    it.each([
      'loadActiveProviderAnalysisData',
      'loadTrackedPlayers',
      'loadTrackedGoalkeepers',
    ] as const)(
      'drops previous data while %s is pending and allows retry after failure',
      async command => {
        vi.mocked(commands.loadTrackingExtent).mockResolvedValue({
          status: 'ok',
          data: { startTimestamp: 10, endTimestamp: 10.2, frameCount: 3 },
        })
        useTrackingStore.setState({
          providerAnalysis: { events: [] } as never,
          trackedPlayers: [{ id: 'old' } as never],
          homeGkId: 'old',
          awayGkId: 'old',
          formationResult: {} as never,
        })
        let fail!: (reason: Error) => void
        vi.mocked(commands[command]).mockReturnValueOnce(
          new Promise<never>((_, reject) => {
            fail = reject
          })
        )
        const show = vi.spyOn(toast, 'error').mockImplementation(() => 0)
        await useTrackingStore.getState().loadTrackingData()
        expect(useTrackingStore.getState()).toMatchObject({
          hasData: true,
          providerAnalysis: null,
          trackedPlayers: [],
          homeGkId: null,
          awayGkId: null,
          formationResult: null,
        })
        fail(new Error('metadata unavailable'))
        await vi.waitFor(() => expect(show).toHaveBeenCalled())
        expect(useTrackingStore.getState().error).toContain(
          'metadata unavailable'
        )
        const action = show.mock.calls.at(-1)?.[1]?.action
        if (!action || typeof action !== 'object' || !('onClick' in action))
          throw new Error('Missing retry')
        action.onClick({} as never)
        await vi.waitFor(() =>
          expect(commands[command]).toHaveBeenCalledTimes(2)
        )
        expect(useTrackingStore.getState().error).toBeNull()
        show.mockRestore()
      }
    )

    it('treats provider frames as imported tracking data', async () => {
      vi.mocked(commands.loadTrackingExtent).mockResolvedValue({
        status: 'ok',
        data: { startTimestamp: 0, endTimestamp: 0, frameCount: 1 },
      })

      const { result } = renderHook(() => useTrackingStore())
      await act(async () => {
        await result.current.loadTrackingData()
      })

      expect(result.current.hasData).toBe(true)
      expect(result.current.hasImportedTrackingData).toBe(true)
    })

    it('does not infer Pitch data from per-video AI detections', async () => {
      vi.mocked(commands.loadTrackingExtent).mockResolvedValue({
        status: 'ok',
        data: null,
      })

      const { result } = renderHook(() => useTrackingStore())
      await act(async () => {
        await result.current.loadTrackingData()
      })

      expect(result.current.hasData).toBe(false)
      expect(result.current.hasImportedTrackingData).toBe(false)
    })
  })
})

/** Minimal `ProviderImportResult` — the store only reads these two fields. */
function providerImportResult(imported: boolean) {
  return {
    status: 'ok' as const,
    data: {
      imported,
      diagnostics: { datasetId: 'dataset-1', warnings: [] },
      exports: [],
    },
  } as unknown as Awaited<ReturnType<typeof commands.importProviderBundle>>
}

describe('TrackingStore provider import lifecycle', () => {
  beforeEach(() => {
    mockProject.state.currentProject.id = 'test-project'
    useTrackingStore.getState().reset()
    vi.mocked(emit).mockClear()
    vi.mocked(commands.importProviderBundle).mockReset()
  })

  it('routes every import through the provider bundle importer', async () => {
    useTrackingStore.setState({
      loadTrackingData: vi.fn().mockResolvedValue(true),
    })
    vi.mocked(commands.importProviderBundle).mockResolvedValue(
      providerImportResult(true)
    )

    await expect(
      useTrackingStore.getState().importTrackingData(['/tmp/legacy.csv'])
    ).resolves.toBe('imported')

    // A single CSV is still a provider bundle (the CanonicalCsv kind), so it
    // goes through the one importer like every other source.
    expect(commands.importProviderBundle).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'test-project' }),
      ['/tmp/legacy.csv'],
      [],
      { homeTeam: null, awayTeam: null }
    )
  })

  it('keeps import status active until refreshed Pitch frames are ready', async () => {
    let finishRefresh: ((loaded: boolean) => void) | undefined
    const loadTrackingData = vi.fn(
      () =>
        new Promise<boolean>(resolve => {
          finishRefresh = resolve
        })
    )
    useTrackingStore.setState({ loadTrackingData })
    vi.mocked(commands.importProviderBundle).mockResolvedValue(
      providerImportResult(true)
    )

    const importPromise = useTrackingStore
      .getState()
      .importTrackingData(['/tmp/new.csv'])

    await vi.waitFor(() => {
      expect(loadTrackingData).toHaveBeenCalled()
      expect(useTrackingStore.getState().isImporting).toBe(true)
      expect(useTrackingStore.getState().importPhase).toBe('refreshing')
    })

    expect(emit).toHaveBeenCalledWith('cross:match-inputs-changed', {
      kind: 'dataset',
      projectDir: '/tmp/test',
      projectId: 'test-project',
    })
    finishRefresh?.(true)
    await expect(importPromise).resolves.toBe('imported')
    expect(useTrackingStore.getState().isImporting).toBe(false)
    expect(useTrackingStore.getState().importPhase).toBe('idle')
  })

  it('reports unchanged imports without altering sync parameters', async () => {
    useTrackingStore.setState({
      syncOffset: 12.5,
      driftRate: 1.003,
      loadTrackingData: vi.fn().mockResolvedValue(true),
    })
    vi.mocked(commands.importProviderBundle).mockResolvedValue(
      providerImportResult(false)
    )

    await expect(
      useTrackingStore.getState().importTrackingData(['/tmp/current.csv'])
    ).resolves.toBe('unchanged')
    expect(emit).not.toHaveBeenCalled()
    expect(useTrackingStore.getState().syncOffset).toBe(12.5)
    expect(useTrackingStore.getState().driftRate).toBe(1.003)
  })
})

describe('TrackingStore command errors', () => {
  beforeEach(() => {
    mockProject.state.currentProject.id = 'test-project'
    useTrackingStore.getState().reset()
  })

  it('surfaces a gap query error without replacing existing gaps', async () => {
    useTrackingStore.setState({
      gaps: [{ start: 1, end: 2, gap_type: 'Minor' }],
    })
    vi.mocked(commands.detectDataGaps).mockResolvedValueOnce({
      status: 'error',
      error: { type: 'Database', message: 'damaged gap row' },
    })

    await useTrackingStore.getState().loadGaps()

    expect(useTrackingStore.getState().gaps).toHaveLength(1)
    expect(useTrackingStore.getState().error).toContain('damaged gap row')
  })

  it('only broadcasts committed clock values', async () => {
    vi.mocked(emit).mockClear()
    useTrackingStore.setState({ syncOffset: 45, driftRate: 1.002 })
    vi.mocked(commands.updateProjectSyncOffset).mockResolvedValueOnce({
      status: 'ok',
      data: { ...savedProject, syncOffsetMs: 45000, driftRate: 1.002 },
    })
    await useTrackingStore.getState().saveSyncParams()
    expect(emit).toHaveBeenCalledWith('cross:match-inputs-changed', {
      kind: 'clock',
      projectId: 'test-project',
      projectDir: '/tmp/test',
      syncOffsetMs: 45000,
      driftRate: 1.002,
    })
  })

  it('surfaces a failed sync save', async () => {
    vi.mocked(emit).mockClear()
    vi.mocked(commands.updateProjectSyncOffset).mockResolvedValueOnce({
      status: 'error',
      error: { type: 'Database', message: 'sync write failed' },
    })

    await useTrackingStore.getState().saveSyncParams()

    expect(emit).not.toHaveBeenCalled()
    expect(useTrackingStore.getState().error).toContain('sync write failed')
  })
})

describe('TrackingStore sync reminder for FIFA annotations', () => {
  const annotation = (projectId: string, coderId: string) =>
    ({ id: `${projectId}-${coderId}`, projectId, coderId }) as Annotation

  beforeEach(() => {
    mockProject.state.currentProject.id = 'test-project'
    useTrackingStore.setState({ syncOffset: 0, driftRate: 1 })
    useAnnotationStore.setState({
      annotations: [annotation('test-project', 'FIFA')],
    })
  })

  it('reminds that FIFA annotations stay where they were imported', async () => {
    const info = vi.spyOn(toast, 'info').mockImplementation(() => 0)
    // The sync saved as it was: nothing moved.
    await useTrackingStore.getState().saveSyncParams()
    expect(info).not.toHaveBeenCalled()

    useTrackingStore.setState({ syncOffset: 1.5 })
    await useTrackingStore.getState().saveSyncParams()
    expect(info).toHaveBeenCalledTimes(1)
    expect(info.mock.calls[0]![0]).toMatch(/^Synchronization saved\./)

    useTrackingStore.setState({ syncOffset: 0, driftRate: 1.0001 })
    await useTrackingStore.getState().saveSyncParams()
    expect(info).toHaveBeenCalledTimes(2)
    info.mockRestore()
  })

  it('says nothing without FIFA annotations in the project', async () => {
    const info = vi.spyOn(toast, 'info').mockImplementation(() => 0)
    useAnnotationStore.setState({
      annotations: [
        annotation('test-project', 'user'),
        annotation('other-project', 'FIFA'),
      ],
    })
    useTrackingStore.setState({ syncOffset: 1.5 })
    await useTrackingStore.getState().saveSyncParams()
    expect(info).not.toHaveBeenCalled()
    info.mockRestore()
  })
})

describe('TrackingStore window residency', () => {
  const frameAt = (timestamp: number, frameId: number) =>
    ({
      frameId,
      timestamp,
      players: [],
      ball: null,
    }) as unknown as BindingTrackingFrame

  /** One frame per second, so a window index maps to a known frame range. */
  const windowFrames = (start: number) =>
    Array.from({ length: TRACKING_WINDOW_SEC }, (_, offset) =>
      frameAt(start + offset, start + offset)
    )

  beforeEach(() => {
    mockProject.state.currentProject.id = 'test-project'
    useTrackingStore.getState().reset()
    vi.mocked(commands.loadTrackingWindow).mockReset()
    vi.mocked(commands.loadTrackingWindow).mockImplementation(
      async (_projectId, startTimestamp) => ({
        status: 'ok',
        data: {
          frames: windowFrames(startTimestamp),
          requestedStart: startTimestamp,
          requestedEnd: startTimestamp + TRACKING_WINDOW_SEC,
          extent: null,
        },
      })
    )
    useTrackingStore.setState({
      extent: { startTimestamp: 0, endTimestamp: 3600, frameCount: 3600 },
      hasData: true,
    })
  })

  it('loads only the window covering the playhead', async () => {
    await useTrackingStore.getState().ensureWindowFor(10)

    expect(commands.loadTrackingWindow).toHaveBeenCalledTimes(1)
    expect(useTrackingStore.getState().residentWindows).toEqual([0])
    expect(useTrackingStore.getState().frames).toHaveLength(TRACKING_WINDOW_SEC)
  })

  it('prefetches the next window before the playhead leaves the resident one', async () => {
    await useTrackingStore.getState().ensureWindowFor(10)
    vi.mocked(commands.loadTrackingWindow).mockClear()

    // 0.8 of the way through window 0 crosses the prefetch threshold.
    await useTrackingStore.getState().ensureWindowFor(TRACKING_WINDOW_SEC * 0.8)

    expect(commands.loadTrackingWindow).toHaveBeenCalledTimes(1)
    expect(
      useTrackingStore.getState().residentWindows.sort((a, b) => a - b)
    ).toEqual([0, 1])
  })

  it('keeps residency bounded while the playhead advances across the match', async () => {
    for (let index = 0; index < 12; index += 1) {
      await useTrackingStore
        .getState()
        .ensureWindowFor(index * TRACKING_WINDOW_SEC + 1)
    }

    const state = useTrackingStore.getState()
    expect(state.residentWindows.length).toBeLessThanOrEqual(3)
    expect(state.frames.length).toBeLessThanOrEqual(3 * TRACKING_WINDOW_SEC)
  })

  it('does not reload a resident window', async () => {
    await useTrackingStore.getState().ensureWindowFor(10)
    vi.mocked(commands.loadTrackingWindow).mockClear()

    await useTrackingStore.getState().ensureWindowFor(12)

    expect(commands.loadTrackingWindow).not.toHaveBeenCalled()
  })

  it('does not display the previous window while a paused seek loads', async () => {
    await useTrackingStore.getState().ensureWindowFor(10)
    let resolveWindow!: (
      value: Awaited<ReturnType<typeof commands.loadTrackingWindow>>
    ) => void
    vi.mocked(commands.loadTrackingWindow).mockImplementation(
      () =>
        new Promise(resolve => {
          resolveWindow = resolve
        })
    )

    // Interpolation alone would clamp 75s to the last frame of window 0.
    expect(useTrackingStore.getState().getFrameAtTime(75)).toBeNull()
    const ready = useTrackingStore.getState().ensureWindowFor(75)
    expect(commands.loadTrackingWindow).toHaveBeenCalledTimes(2)

    resolveWindow({
      status: 'ok',
      data: {
        frames: [frameAt(75, 75)],
        requestedStart: TRACKING_WINDOW_SEC,
        requestedEnd: TRACKING_WINDOW_SEC * 2,
        extent: null,
      },
    })
    await ready
    expect(useTrackingStore.getState().getFrameAtTime(75)?.timestamp).toBe(75)
  })

  it('waits for an in-flight window before an offline caller renders it', async () => {
    let resolveWindow!: (
      value: Awaited<ReturnType<typeof commands.loadTrackingWindow>>
    ) => void
    vi.mocked(commands.loadTrackingWindow).mockImplementation(
      () =>
        new Promise(resolve => {
          resolveWindow = resolve
        })
    )

    const playbackLoad = useTrackingStore.getState().ensureWindowFor(10)
    const exportLoad = useTrackingStore.getState().ensureWindowFor(10)
    let exportReady = false
    void exportLoad.then(() => {
      exportReady = true
    })
    await Promise.resolve()
    expect(commands.loadTrackingWindow).toHaveBeenCalledTimes(1)
    expect(exportReady).toBe(false)

    resolveWindow({
      status: 'ok',
      data: {
        frames: [frameAt(10, 10)],
        requestedStart: 0,
        requestedEnd: TRACKING_WINDOW_SEC,
        extent: null,
      },
    })
    await Promise.all([playbackLoad, exportLoad])
    expect(exportReady).toBe(true)
    expect(useTrackingStore.getState().frames[0]?.frameId).toBe(10)
  })

  it('propagates a failed in-flight window to an offline caller', async () => {
    let resolveWindow!: (
      value: Awaited<ReturnType<typeof commands.loadTrackingWindow>>
    ) => void
    vi.mocked(commands.loadTrackingWindow).mockImplementation(
      () =>
        new Promise(resolve => {
          resolveWindow = resolve
        })
    )
    const playbackLoad = useTrackingStore.getState().ensureWindowFor(10)
    const exportLoad = useTrackingStore.getState().ensureWindowFor(10)
    resolveWindow({
      status: 'error',
      error: { type: 'Database', message: 'window failed' },
    } as Awaited<ReturnType<typeof commands.loadTrackingWindow>>)
    await expect(playbackLoad).rejects.toThrow('window failed')
    await expect(exportLoad).rejects.toThrow('window failed')
  })

  it('does not let a slow window from the previous project populate the new project', async () => {
    let resolveA!: (
      value: Awaited<ReturnType<typeof commands.loadTrackingWindow>>
    ) => void
    let resolveB!: (
      value: Awaited<ReturnType<typeof commands.loadTrackingWindow>>
    ) => void
    vi.mocked(commands.loadTrackingWindow).mockImplementation(
      projectId =>
        new Promise(resolve => {
          if (projectId === 'project-a') resolveA = resolve
          else resolveB = resolve
        })
    )

    mockProject.state.currentProject.id = 'project-a'
    const loadA = useTrackingStore.getState().ensureWindowFor(10)

    useTrackingStore.getState().reset()
    mockProject.state.currentProject.id = 'project-b'
    useTrackingStore.setState({
      extent: { startTimestamp: 0, endTimestamp: 3600, frameCount: 3600 },
      hasData: true,
    })
    const loadB = useTrackingStore.getState().ensureWindowFor(10)

    resolveB({
      status: 'ok',
      data: {
        frames: [frameAt(10, 200)],
        requestedStart: 0,
        requestedEnd: TRACKING_WINDOW_SEC,
        extent: null,
      },
    })
    await loadB
    expect(
      useTrackingStore.getState().frames.map(frame => frame.frameId)
    ).toEqual([200])

    resolveA({
      status: 'ok',
      data: {
        frames: [frameAt(10, 100)],
        requestedStart: 0,
        requestedEnd: TRACKING_WINDOW_SEC,
        extent: null,
      },
    })
    await loadA
    expect(
      useTrackingStore.getState().frames.map(frame => frame.frameId)
    ).toEqual([200])

    mockProject.state.currentProject.id = 'test-project'
  })
})
