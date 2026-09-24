import { act } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { AiTrackingEventScope } from '@/features/tracking-ai/utils/aiTrackingEvent'

type EventHandler = (event: { payload: Record<string, unknown> }) => void

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, EventHandler>(),
  order: [] as string[],
  failListenName: null as string | null,
  listenDelays: new Map<string, Promise<void>>(),
  startAiTracking: vi.fn(),
  listAiTrackingQueue: vi.fn(),
  cancelAiTracking: vi.fn(),
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(
    async (name: string, handler: EventHandler): Promise<() => void> => {
      mocks.order.push(`listen:${name}`)
      await mocks.listenDelays.get(name)
      if (name === mocks.failListenName) {
        throw new Error(`failed to listen: ${name}`)
      }
      mocks.handlers.set(name, handler)
      return () => mocks.handlers.delete(name)
    }
  ),
}))

vi.mock('@/shared/types', () => ({
  commands: {
    startAiTracking: mocks.startAiTracking,
    listAiTrackingQueue: mocks.listAiTrackingQueue,
    cancelAiTracking: mocks.cancelAiTracking,
  },
}))

import { useTrackingStore } from './trackingStore'
import { useProjectStore } from './projectStore'

const request = {
  projectId: 'project-a',
  videoId: 'clip-a.mp4',
  videoPath: '/project/clips/clip-a.mp4',
  calibrationId: 'calibration-a',
  frameSkip: 2,
}

function emit(name: string, payload: Record<string, unknown>) {
  const handler = mocks.handlers.get(name)
  if (!handler) throw new Error(`No listener registered for ${name}`)
  act(() => handler({ payload }))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.handlers.clear()
  mocks.order.length = 0
  mocks.failListenName = null
  mocks.listenDelays.clear()
  useProjectStore.setState({
    currentProject: {
      id: request.projectId,
      projectDir: '/project',
    } as any,
    projectEpoch: 0,
  })
  useTrackingStore.setState(state => ({
    aiTracking: {
      ...state.aiTracking,
      isRunning: false,
      jobId: null,
      projectId: null,
      videoId: null,
      progress: 0,
      currentFrame: 0,
      totalFrames: 0,
      error: null,
    },
  }))
  mocks.listAiTrackingQueue.mockResolvedValue({ status: 'ok', data: [] })
  mocks.cancelAiTracking.mockResolvedValue({ status: 'ok', data: null })
})

describe('trackingStore AI event lifecycle', () => {
  it('registers scoped listeners before Rust starts and handles a fast completion', async () => {
    mocks.startAiTracking.mockImplementation(
      async (input: AiTrackingEventScope) => {
        mocks.order.push('command:start')
        emit('ai-tracking-complete', {
          jobId: input.jobId,
          projectId: input.projectId,
          videoId: input.videoId,
          totalFrames: 4,
        })
        return { status: 'ok', data: input.jobId }
      }
    )

    const jobId = await useTrackingStore.getState().startAITracking(request)

    expect(jobId).toEqual(expect.any(String))
    expect(
      mocks.order.filter(entry => entry !== 'listen:ai-tracking-backend')
    ).toEqual([
      'listen:ai-tracking-progress',
      'listen:ai-tracking-complete',
      'listen:ai-tracking-error',
      'command:start',
    ])
    expect(useTrackingStore.getState().aiTracking).toMatchObject({
      isRunning: false,
      jobId,
      projectId: request.projectId,
      videoId: request.videoId,
      progress: 100,
      currentFrame: 4,
      totalFrames: 4,
    })
  })

  it('ignores progress from another project, clip or job', async () => {
    mocks.startAiTracking.mockImplementation(
      async (input: AiTrackingEventScope) => ({
        status: 'ok',
        data: input.jobId,
      })
    )
    const jobId = await useTrackingStore.getState().startAITracking(request)
    expect(jobId).not.toBeNull()

    emit('ai-tracking-progress', {
      jobId,
      projectId: request.projectId,
      videoId: 'other.mp4',
      currentFrame: 90,
      totalFrames: 100,
    })
    expect(useTrackingStore.getState().aiTracking.progress).toBe(0)

    emit('ai-tracking-progress', {
      jobId,
      projectId: request.projectId,
      videoId: request.videoId,
      currentFrame: 50,
      totalFrames: 100,
    })
    expect(useTrackingStore.getState().aiTracking.progress).toBe(50)
  })

  it('treats a recoverable runner error as terminal for the current attempt', async () => {
    mocks.startAiTracking.mockImplementation(
      async (input: AiTrackingEventScope) => ({
        status: 'ok',
        data: input.jobId,
      })
    )
    const jobId = await useTrackingStore.getState().startAITracking(request)

    emit('ai-tracking-error', {
      jobId,
      projectId: request.projectId,
      videoId: request.videoId,
      message: 'calibration needs adjustment',
      recoverable: true,
    })

    expect(useTrackingStore.getState().aiTracking).toMatchObject({
      isRunning: false,
      error: 'calibration needs adjustment',
    })
    expect(mocks.handlers.has('ai-tracking-progress')).toBe(false)
  })

  it('cleans partial listeners before reporting a start failure', async () => {
    mocks.failListenName = 'ai-tracking-complete'

    await expect(
      useTrackingStore.getState().startAITracking(request)
    ).resolves.toBeNull()

    expect(mocks.startAiTracking).not.toHaveBeenCalled()
    expect(mocks.handlers.has('ai-tracking-progress')).toBe(false)
    expect(useTrackingStore.getState().aiTracking).toMatchObject({
      isRunning: false,
      jobId: null,
      projectId: null,
      videoId: null,
    })
  })

  it('cancels the scoped native job when the project store resets', () => {
    useTrackingStore.setState(state => ({
      aiTracking: {
        ...state.aiTracking,
        isRunning: true,
        ...scopeFor(request, 'job-reset'),
      },
    }))

    useTrackingStore.getState().reset()

    expect(mocks.cancelAiTracking).toHaveBeenCalledWith('job-reset')
    expect(useTrackingStore.getState().aiTracking).toMatchObject({
      isRunning: false,
      jobId: null,
      projectId: null,
      videoId: null,
    })
  })

  it('does not invoke Rust when reset invalidates an awaited listener registration', async () => {
    let releaseListener!: () => void
    const listenerGate = new Promise<void>(resolve => {
      releaseListener = resolve
    })
    mocks.listenDelays.set('ai-tracking-progress', listenerGate)

    const start = useTrackingStore.getState().startAITracking(request)
    await vi.waitFor(() =>
      expect(mocks.order).toContain('listen:ai-tracking-progress')
    )
    useTrackingStore.getState().reset()
    releaseListener()

    await expect(start).resolves.toBeNull()
    expect(mocks.startAiTracking).not.toHaveBeenCalled()
    expect(mocks.handlers.has('ai-tracking-progress')).toBe(false)
  })

  it('a late failed start cannot clear the replacement task', async () => {
    let rejectFirstStart!: (reason: Error) => void
    const firstStart = new Promise<never>((_, reject) => {
      rejectFirstStart = reject
    })
    mocks.startAiTracking
      .mockImplementationOnce(() => firstStart)
      .mockImplementationOnce(async (input: AiTrackingEventScope) => ({
        status: 'ok',
        data: input.jobId,
      }))

    const stale = useTrackingStore.getState().startAITracking(request)
    await vi.waitFor(() =>
      expect(mocks.startAiTracking).toHaveBeenCalledTimes(1)
    )
    useTrackingStore.getState().reset()
    const replacement = await useTrackingStore.getState().startAITracking({
      ...request,
      videoId: 'clip-b.mp4',
    })
    expect(replacement).not.toBeNull()

    rejectFirstStart(new Error('late failure'))
    await expect(stale).resolves.toBeNull()
    expect(useTrackingStore.getState().aiTracking).toMatchObject({
      isRunning: true,
      jobId: replacement,
      videoId: 'clip-b.mp4',
      error: null,
    })
    expect(mocks.handlers.has('ai-tracking-progress')).toBe(true)
  })

  it('a late cancel response cannot overwrite the replacement task', async () => {
    let resolveCancel!: (result: {
      status: 'error'
      error: { message: string }
    }) => void
    mocks.cancelAiTracking.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveCancel = resolve
        })
    )
    mocks.startAiTracking.mockImplementation(
      async (input: AiTrackingEventScope) => ({
        status: 'ok',
        data: input.jobId,
      })
    )
    useTrackingStore.setState(state => ({
      aiTracking: {
        ...state.aiTracking,
        isRunning: true,
        ...scopeFor(request, 'job-cancelled'),
      },
    }))

    const staleCancel = useTrackingStore
      .getState()
      .cancelAITracking('job-cancelled')
    const replacement = await useTrackingStore.getState().startAITracking({
      ...request,
      videoId: 'clip-b.mp4',
    })

    resolveCancel({ status: 'error', error: { message: 'late cancel error' } })
    await staleCancel
    expect(useTrackingStore.getState().aiTracking).toMatchObject({
      isRunning: true,
      jobId: replacement,
      videoId: 'clip-b.mp4',
      error: null,
    })
    expect(mocks.handlers.has('ai-tracking-progress')).toBe(true)
  })
})

function scopeFor(
  input: Pick<typeof request, 'projectId' | 'videoId'>,
  jobId: string
) {
  return {
    jobId,
    projectId: input.projectId,
    videoId: input.videoId,
  }
}
