import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { FieldCalibration } from '@/lib/bindings'
import { useCalibrationStore } from '@/shared/stores/calibrationStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'

const commandMocks = vi.hoisted(() => ({
  hasAiTrackingForVideo: vi.fn(),
  loadCalibration: vi.fn(),
}))

vi.mock('@/lib/bindings', () => ({ commands: commandMocks }))

import {
  ensureTrackingForFollow,
  useAutoTrackingPipeline,
} from './useAutoTrackingPipeline'

const request = {
  projectId: 'project-1',
  videoId: 'clip.mp4',
  videoPath: '/project/clips/clip.mp4',
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  useTrackingStore.setState(state => ({
    aiTracking: {
      ...state.aiTracking,
      isRunning: false,
      jobId: null,
      projectId: null,
      videoId: null,
      progress: 0,
      error: null,
    },
  }))
})

describe('ensureTrackingForFollow', () => {
  it('reuses the running job only for the same clip', async () => {
    useTrackingStore.setState(state => ({
      aiTracking: {
        ...state.aiTracking,
        isRunning: true,
        jobId: 'job-1',
        projectId: request.projectId,
        videoId: request.videoId,
      },
    }))

    await expect(ensureTrackingForFollow(request)).resolves.toEqual({
      status: 'running',
    })
    expect(commandMocks.hasAiTrackingForVideo).not.toHaveBeenCalled()
  })

  it('reports busy when another clip owns the running job', async () => {
    useTrackingStore.setState(state => ({
      aiTracking: {
        ...state.aiTracking,
        isRunning: true,
        jobId: 'job-1',
        projectId: request.projectId,
        videoId: 'other-clip.mp4',
      },
    }))

    await expect(ensureTrackingForFollow(request)).resolves.toEqual({
      status: 'busy',
    })
    expect(commandMocks.hasAiTrackingForVideo).not.toHaveBeenCalled()
  })

  it('reuses persisted tracks without starting another job', async () => {
    commandMocks.hasAiTrackingForVideo.mockResolvedValue({
      status: 'ok',
      data: true,
    })
    const start = vi.spyOn(useTrackingStore.getState(), 'startAITracking')

    await expect(ensureTrackingForFollow(request)).resolves.toEqual({
      status: 'ready',
    })
    expect(start).not.toHaveBeenCalled()
  })

  it('starts a tracking job from the stored initial calibration', async () => {
    commandMocks.hasAiTrackingForVideo.mockResolvedValue({
      status: 'ok',
      data: false,
    })
    commandMocks.loadCalibration.mockResolvedValue({
      status: 'ok',
      data: { id: 'calibration-1' },
    })
    const start = vi
      .spyOn(useTrackingStore.getState(), 'startAITracking')
      .mockResolvedValue('job-1')

    await expect(ensureTrackingForFollow(request)).resolves.toEqual({
      status: 'started',
    })
    expect(start).toHaveBeenCalledWith({
      ...request,
      calibrationId: 'calibration-1',
      frameSkip: 2,
    })
  })

  it('reports that calibration is required before starting', async () => {
    commandMocks.hasAiTrackingForVideo.mockResolvedValue({
      status: 'ok',
      data: false,
    })
    commandMocks.loadCalibration.mockResolvedValue({
      status: 'ok',
      data: null,
    })

    await expect(ensureTrackingForFollow(request)).resolves.toEqual({
      status: 'calibration-required',
    })
  })

  it('does not treat a tracking IPC error as no persisted tracks', async () => {
    commandMocks.hasAiTrackingForVideo.mockResolvedValue({
      status: 'error',
      error: { type: 'Database', message: 'query failed' },
    })

    await expect(ensureTrackingForFollow(request)).resolves.toEqual({
      status: 'failed',
    })
    expect(commandMocks.loadCalibration).not.toHaveBeenCalled()
  })

  it('does not treat a calibration IPC error as a missing calibration', async () => {
    commandMocks.hasAiTrackingForVideo.mockResolvedValue({
      status: 'ok',
      data: false,
    })
    commandMocks.loadCalibration.mockResolvedValue({
      status: 'error',
      error: { type: 'Database', message: 'query failed' },
    })

    await expect(ensureTrackingForFollow(request)).resolves.toEqual({
      status: 'failed',
    })
  })
})

describe('clip-entry cached calibration stamp', () => {
  const cal = { id: 'cal-1' } as unknown as FieldCalibration

  beforeEach(() => {
    useCalibrationStore.getState().beginClip(null)
  })

  it('fills in the cached calibration when nothing better is known', async () => {
    commandMocks.loadCalibration.mockResolvedValue({ status: 'ok', data: cal })

    renderHook(() => useAutoTrackingPipeline(request))

    await waitFor(() => {
      expect(useCalibrationStore.getState().method).toBe('cached')
    })
    expect(useCalibrationStore.getState().status).toBe('auto')
  })

  it('does not overwrite a live result that landed while the load was in flight', async () => {
    // The load is not cancelled by a running Auto map, so it can resolve after
    // that pass has written a real confidence. Stamping `cached` there would
    // zero the confidence AND hide the "Auto map complete (…%)" line, because
    // the panel reads method === 'cached' as "already tracked".
    let releaseLoad: ((value: unknown) => void) | undefined
    commandMocks.loadCalibration.mockReturnValue(
      new Promise(resolve => {
        releaseLoad = resolve
      })
    )

    renderHook(() => useAutoTrackingPipeline(request))
    expect(useCalibrationStore.getState().status).toBe('idle')

    // Auto map finishes first.
    act(() => {
      useCalibrationStore
        .getState()
        .setResolved(cal, 'auto', 'per-frame', 0.9132)
    })

    // …and only now does the clip-entry load come back.
    await act(async () => {
      releaseLoad?.({ status: 'ok', data: cal })
      await Promise.resolve()
    })

    const store = useCalibrationStore.getState()
    expect(store.method).toBe('per-frame')
    expect(store.confidence).toBeCloseTo(0.9132)
  })

  it('does not stamp over a clip the store has already moved away from', async () => {
    let releaseLoad: ((value: unknown) => void) | undefined
    commandMocks.loadCalibration.mockReturnValue(
      new Promise(resolve => {
        releaseLoad = resolve
      })
    )

    renderHook(() => useAutoTrackingPipeline(request))
    act(() => {
      useCalibrationStore.getState().beginClip('another-clip.mp4')
    })

    await act(async () => {
      releaseLoad?.({ status: 'ok', data: cal })
      await Promise.resolve()
    })

    const store = useCalibrationStore.getState()
    expect(store.videoId).toBe('another-clip.mp4')
    expect(store.calibration).toBeNull()
  })
})
