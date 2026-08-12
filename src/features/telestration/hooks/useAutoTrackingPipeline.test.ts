import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useTrackingStore } from '@/shared/stores/trackingStore'

const commandMocks = vi.hoisted(() => ({
  hasAiTrackingForVideo: vi.fn(),
  loadCalibration: vi.fn(),
}))

vi.mock('@/lib/bindings', () => ({ commands: commandMocks }))

import { ensureTrackingForFollow } from './useAutoTrackingPipeline'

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
