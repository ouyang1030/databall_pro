import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type FrameEventHandler = (event: { payload: Record<string, unknown> }) => void

const mocks = vi.hoisted(() => ({
  frameHandler: null as FrameEventHandler | null,
  loadFrames: vi.fn(),
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, handler: FrameEventHandler) => {
    if (name === 'tracking-frame-batch') mocks.frameHandler = handler
    return () => {
      if (mocks.frameHandler === handler) mocks.frameHandler = null
    }
  }),
}))

vi.mock('@/lib/bindings', () => ({
  commands: {
    loadAiDetectionFrameWindow: mocks.loadFrames,
  },
}))

import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useDetectionFrames } from './useDetectionFrames'

const scope = {
  jobId: 'job-a',
  projectId: 'project-a',
  videoId: 'clip-a.mp4',
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.frameHandler = null
  mocks.loadFrames.mockResolvedValue({ status: 'ok', data: [] })
  useTrackingStore.setState(state => ({
    aiTracking: {
      ...state.aiTracking,
      isRunning: true,
      ...scope,
    },
  }))
})

async function flushWindowLoads() {
  await act(async () => {
    await Promise.all(
      mocks.loadFrames.mock.results.map(call => call.value as Promise<unknown>)
    )
    await Promise.resolve()
  })
}

describe('useDetectionFrames live event scope', () => {
  it('hydrates bounded current and adjacent windows instead of the full clip', async () => {
    const { result, unmount } = renderHook(() =>
      useDetectionFrames('/project/clips/clip-a.mp4', {
        projectId: scope.projectId,
        videoId: scope.videoId,
        sourceVideoSize: { width: 1000, height: 500 },
      })
    )

    await waitFor(() => expect(mocks.loadFrames).toHaveBeenCalledTimes(2))
    expect(mocks.loadFrames.mock.calls).toEqual([
      [scope.projectId, scope.videoId, 0, 34_000],
      [scope.projectId, scope.videoId, 26_000, 64_000],
    ])

    act(() => {
      result.current.getFrameAt(95)
    })
    await waitFor(() => expect(mocks.loadFrames).toHaveBeenCalledTimes(4))
    expect(mocks.loadFrames).toHaveBeenCalledWith(
      scope.projectId,
      scope.videoId,
      86_000,
      124_000
    )
    await flushWindowLoads()
    unmount()
  })

  it('waits for the requested resident window before an export frame is read', async () => {
    const { result, unmount } = renderHook(() =>
      useDetectionFrames('/project/clips/clip-a.mp4', {
        projectId: scope.projectId,
        videoId: scope.videoId,
        sourceVideoSize: { width: 1000, height: 500 },
      })
    )
    await waitFor(() => expect(mocks.loadFrames).toHaveBeenCalledTimes(2))
    await flushWindowLoads()

    const deferred: ((value: { status: 'ok'; data: unknown[] }) => void)[] = []
    mocks.loadFrames.mockImplementation(
      () =>
        new Promise(resolve => {
          deferred.push(resolve)
        })
    )

    let prepared = false
    const prepare = result.current.prepareFrameAt(95).then(() => {
      prepared = true
    })
    await waitFor(() => expect(deferred).toHaveLength(2))
    expect(prepared).toBe(false)

    await act(async () => {
      for (const resolve of deferred) {
        resolve({
          status: 'ok',
          data: [{ frameIdx: 950, tsMs: 95_000, detections: [] }],
        })
      }
      await prepare
    })

    expect(prepared).toBe(true)
    expect(result.current.getFrameAt(95)?.frameIdx).toBe(950)
    unmount()
  })

  it('buffers only frames belonging to the active selected job', async () => {
    mocks.loadFrames.mockResolvedValue({
      status: 'ok',
      data: [{ frameIdx: 10, tsMs: 1000, detections: [] }],
    })
    const { result, unmount } = renderHook(() =>
      useDetectionFrames('/project/clips/clip-a.mp4', {
        projectId: scope.projectId,
        videoId: scope.videoId,
        sourceVideoSize: { width: 1000, height: 500 },
      })
    )
    await waitFor(() => expect(mocks.loadFrames).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(mocks.frameHandler).not.toBeNull())
    await waitFor(() => expect(result.current.getFrameAt(1)?.frameIdx).toBe(10))
    await flushWindowLoads()

    act(() => {
      mocks.frameHandler?.({
        payload: {
          ...scope,
          jobId: 'cancelled-job',
          frames: [
            {
              frameIdx: 0,
              tsMs: 0,
              detections: [],
            },
          ],
        },
      })
    })
    expect(result.current.getFrameAt(0)).toBeNull()

    act(() => {
      mocks.frameHandler?.({
        payload: {
          ...scope,
          frames: [
            {
              frameIdx: 0,
              tsMs: 0,
              detections: [
                {
                  trackId: 7,
                  cls: 'player',
                  bbox: [100, 50, 20, 40],
                  conf: 0.9,
                },
              ],
            },
          ],
        },
      })
    })

    expect(result.current.getFrameAt(0)?.detections[0]).toMatchObject({
      trackId: 7,
      bbox: [0.1, 0.1, 0.02, 0.08],
    })
    unmount()
  })

  it('merges every frame in a batch, not just the first', async () => {
    // The pipeline emits one event per batch of 300 frames. Handling only the
    // first — or refreshing once and dropping the rest — would leave the
    // overlay showing one frame in every 300 during a live job, which looks
    // like a slow tracker rather than a bug.
    const { result, unmount } = renderHook(() =>
      useDetectionFrames('/project/clips/clip-a.mp4', {
        projectId: scope.projectId,
        videoId: scope.videoId,
        sourceVideoSize: { width: 1000, height: 500 },
      })
    )

    await waitFor(() => expect(mocks.frameHandler).not.toBeNull())
    await flushWindowLoads()

    act(() => {
      mocks.frameHandler?.({
        payload: {
          ...scope,
          frames: [0, 1, 2].map(index => ({
            frameIdx: index,
            tsMs: index * 40,
            detections: [
              {
                trackId: 10 + index,
                cls: 'player',
                bbox: [100, 50, 20, 40],
                conf: 0.9,
              },
            ],
          })),
        },
      })
    })

    // `getFrameAt` takes seconds; the frames are 40 ms apart.
    for (const index of [0, 1, 2]) {
      expect(
        result.current.getFrameAt((index * 40) / 1000)?.detections[0]?.trackId,
        `frame ${index} of the batch was dropped`
      ).toBe(10 + index)
    }
    unmount()
  })
})
