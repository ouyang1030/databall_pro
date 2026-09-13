import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { FieldCalibration } from '@/lib/bindings'
import { useCalibrationStore } from '@/shared/stores/calibrationStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'

const commandMocks = vi.hoisted(() => ({
  hasAiTrackingForVideo: vi.fn(),
  loadCalibration: vi.fn(),
  calibrationOverallConfidence: vi.fn(),
  hasFieldTrackForVideo: vi.fn(),
  listCalibrationKeyframes: vi.fn(),
}))

vi.mock('@/lib/bindings', () => ({ commands: commandMocks }))

import {
  ensureTrackingForFollow,
  evaluateTrackingGate,
  maybeAutoStartAiTracking,
  startTrackingManually,
  useAutoTrackingPipeline,
} from './useAutoTrackingPipeline'

const request = {
  projectId: 'project-1',
  videoId: 'clip.mp4',
  videoPath: '/project/clips/clip.mp4',
}

const ok = <T>(data: T) => ({ status: 'ok' as const, data })

/** An untracked clip with a stored calibration, at the given confidence. A
 *  moving camera has two keyframes; `dense` says whether Auto map has run. */
function clip({
  confidence,
  moving = false,
  dense = false,
}: {
  confidence: number
  moving?: boolean
  dense?: boolean
}) {
  commandMocks.hasAiTrackingForVideo.mockResolvedValue(ok(false))
  commandMocks.loadCalibration.mockResolvedValue(ok({ id: 'calibration-1' }))
  commandMocks.calibrationOverallConfidence.mockResolvedValue(ok(confidence))
  commandMocks.hasFieldTrackForVideo.mockResolvedValue(ok(dense))
  commandMocks.listCalibrationKeyframes.mockResolvedValue(
    ok(moving ? [{}, {}] : [{}])
  )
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
    clip({ confidence: 0.95 })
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

  it('starts below the confidence threshold, as an explicit request', async () => {
    clip({ confidence: 0.84 })
    const start = vi
      .spyOn(useTrackingStore.getState(), 'startAITracking')
      .mockResolvedValue('job-1')

    await expect(ensureTrackingForFollow(request)).resolves.toEqual({
      status: 'started',
    })
    expect(start).toHaveBeenCalledOnce()
  })

  it('refuses a moving-camera clip that has no dense field track', async () => {
    clip({ confidence: 0.95, moving: true, dense: false })
    const start = vi.spyOn(useTrackingStore.getState(), 'startAITracking')

    await expect(ensureTrackingForFollow(request)).resolves.toEqual({
      status: 'needs-field-track',
    })
    expect(start).not.toHaveBeenCalled()
  })

  it('binds an already-tracked moving clip even without a dense track', async () => {
    clip({ confidence: 0.5, moving: true, dense: false })
    commandMocks.hasAiTrackingForVideo.mockResolvedValue(ok(true))

    await expect(ensureTrackingForFollow(request)).resolves.toEqual({
      status: 'ready',
    })
    expect(commandMocks.hasFieldTrackForVideo).not.toHaveBeenCalled()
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

describe('evaluateTrackingGate', () => {
  it('is ready at the threshold', async () => {
    clip({ confidence: 0.9 })

    await expect(evaluateTrackingGate(request)).resolves.toEqual({
      state: 'ready',
      confidence: 0.9,
      calibrationId: 'calibration-1',
    })
  })

  it('withholds below the threshold', async () => {
    clip({ confidence: 0.899 })

    await expect(evaluateTrackingGate(request)).resolves.toEqual({
      state: 'below-threshold',
      confidence: 0.899,
      calibrationId: 'calibration-1',
    })
  })

  it('reports the dense-track requirement before the threshold', async () => {
    clip({ confidence: 0.6, moving: true, dense: false })

    await expect(evaluateTrackingGate(request)).resolves.toEqual({
      state: 'needs-field-track',
      confidence: 0.6,
    })
  })

  it('lets a moving clip through once Auto map has run', async () => {
    clip({ confidence: 0.84, moving: true, dense: true })

    await expect(evaluateTrackingGate(request)).resolves.toMatchObject({
      state: 'below-threshold',
    })
  })

  it('reports a missing calibration', async () => {
    clip({ confidence: 0 })
    commandMocks.loadCalibration.mockResolvedValue(ok(null))

    await expect(evaluateTrackingGate(request)).resolves.toEqual({
      state: 'no-calibration',
    })
  })

  it('recomputes confidence rather than trusting a cached zero', async () => {
    // A re-opened clip carries the cached stamp's confidence of 0.
    useCalibrationStore.getState().setConfidence(0)
    clip({ confidence: 0.76 })

    await expect(evaluateTrackingGate(request)).resolves.toMatchObject({
      state: 'below-threshold',
      confidence: 0.76,
    })
    expect(commandMocks.calibrationOverallConfidence).toHaveBeenCalledOnce()
  })

  it('throws on an IPC failure instead of guessing a state', async () => {
    clip({ confidence: 0.95 })
    commandMocks.hasFieldTrackForVideo.mockResolvedValue({
      status: 'error',
      error: { type: 'Database', message: 'query failed' },
    })

    await expect(evaluateTrackingGate(request)).rejects.toThrow('query failed')
  })
})

describe('startTrackingManually', () => {
  it('starts below the threshold with the current calibration', async () => {
    clip({ confidence: 0.84 })
    const start = vi
      .spyOn(useTrackingStore.getState(), 'startAITracking')
      .mockResolvedValue('job-1')

    await expect(startTrackingManually(request)).resolves.toMatchObject({
      state: 'below-threshold',
    })
    expect(start).toHaveBeenCalledWith({
      ...request,
      calibrationId: 'calibration-1',
      frameSkip: 2,
    })
  })

  it.each([
    ['needs-field-track', () => clip({ confidence: 0.84, moving: true })],
    [
      'no-calibration',
      () => {
        clip({ confidence: 0 })
        commandMocks.loadCalibration.mockResolvedValue(ok(null))
      },
    ],
    [
      'already-tracked',
      () => {
        clip({ confidence: 0.84 })
        commandMocks.hasAiTrackingForVideo.mockResolvedValue(ok(true))
      },
    ],
  ])('does not start on %s', async (state, arrange) => {
    arrange()
    const start = vi.spyOn(useTrackingStore.getState(), 'startAITracking')

    await expect(startTrackingManually(request)).resolves.toMatchObject({
      state,
    })
    expect(start).not.toHaveBeenCalled()
  })

  it('does not start while a job is running', async () => {
    useTrackingStore.setState(state => ({
      aiTracking: {
        ...state.aiTracking,
        isRunning: true,
        projectId: request.projectId,
        videoId: 'other-clip.mp4',
      },
    }))
    const start = vi.spyOn(useTrackingStore.getState(), 'startAITracking')

    await expect(startTrackingManually(request)).resolves.toEqual({
      state: 'running',
      sameClip: false,
    })
    expect(start).not.toHaveBeenCalled()
  })
})

describe('maybeAutoStartAiTracking', () => {
  it('starts at or above the threshold', async () => {
    clip({ confidence: 0.93 })
    const start = vi
      .spyOn(useTrackingStore.getState(), 'startAITracking')
      .mockResolvedValue('job-1')

    await maybeAutoStartAiTracking(request)

    expect(start).toHaveBeenCalledOnce()
    expect(useCalibrationStore.getState().confidence).toBeCloseTo(0.93)
  })

  it('does not start below the threshold', async () => {
    clip({ confidence: 0.84 })
    const start = vi.spyOn(useTrackingStore.getState(), 'startAITracking')

    await maybeAutoStartAiTracking(request)

    expect(start).not.toHaveBeenCalled()
    expect(useTrackingStore.getState().aiTracking.error).toBeNull()
  })

  it('does not re-run tracks started below the threshold on a later correction', async () => {
    clip({ confidence: 0.91 })
    commandMocks.hasAiTrackingForVideo.mockResolvedValue(ok(true))
    const start = vi.spyOn(useTrackingStore.getState(), 'startAITracking')

    await maybeAutoStartAiTracking(request)

    expect(start).not.toHaveBeenCalled()
  })

  it('re-tracks an already-tracked clip when Auto map forces it', async () => {
    clip({ confidence: 0.92 })
    commandMocks.hasAiTrackingForVideo.mockResolvedValue(ok(true))
    const start = vi
      .spyOn(useTrackingStore.getState(), 'startAITracking')
      .mockResolvedValue('job-1')

    await maybeAutoStartAiTracking({
      ...request,
      confidence: 0.92,
      force: true,
    })

    expect(start).toHaveBeenCalledOnce()
    expect(commandMocks.calibrationOverallConfidence).not.toHaveBeenCalled()
  })

  it('asks for Auto map only when a moving clip is otherwise confident', async () => {
    clip({ confidence: 0.95, moving: true })
    await maybeAutoStartAiTracking(request)
    expect(useTrackingStore.getState().aiTracking.error).toMatch(/Auto map/)

    useTrackingStore.getState().setAITrackingNotice(null)
    clip({ confidence: 0.7, moving: true })
    await maybeAutoStartAiTracking(request)
    expect(useTrackingStore.getState().aiTracking.error).toBeNull()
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
