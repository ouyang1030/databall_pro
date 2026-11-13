import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '@/lib/bindings'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useLiveStore } from '@/shared/stores/liveStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useCreateProject } from './useCreateProject'

const { createProject, stopLiveCapture } = vi.hoisted(() => ({
  createProject: vi.fn(),
  stopLiveCapture: vi.fn(),
}))
vi.mock('@/lib/bindings', () => ({ commands: { createProject } }))
vi.mock('@/lib/tauri-bindings', () => ({ commands: { stopLiveCapture } }))

const created = {
  id: 'b',
  name: 'B',
  projectDir: '/projects/b',
  videoPath: '/videos/b.mp4',
  syncOffsetMs: 0,
  driftRate: 1,
} as Project

describe('useCreateProject', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    createProject.mockResolvedValue({ status: 'ok', data: created })
    stopLiveCapture.mockResolvedValue({ status: 'ok', data: '' })
    useAnnotationStore.setState({ loadAnnotations: vi.fn(async () => {}) })
    useCodeWindowStore.setState({ loadLayout: vi.fn(async () => {}) })
  })

  it('does not carry the open project’s tracking data into the new one', async () => {
    useProjectStore.setState({ currentProject: { ...created, id: 'a' } })
    useTrackingStore.setState({
      hasData: true,
      hasImportedTrackingData: true,
      extent: { startSec: 0, endSec: 5400 } as never,
    })

    const { result } = renderHook(() => useCreateProject())
    await act(async () => {
      await result.current.createProject({
        name: 'B',
        projectDir: '/projects/b',
        videoPath: '/videos/b.mp4',
        schemePath: null,
      })
    })

    expect(useProjectStore.getState().currentProject?.id).toBe('b')
    // The new project's database is empty; the pitch must not show A's players.
    expect(useTrackingStore.getState().hasData).toBe(false)
    expect(useTrackingStore.getState().extent).toBeNull()
  })

  const input = {
    name: 'B',
    projectDir: '/projects/b',
    videoPath: '/videos/b.mp4',
    schemePath: null,
  }

  it('starts the new project’s video at its first frame', async () => {
    useProjectStore.setState({
      currentProject: { ...created, id: 'a', videoPath: '/videos/a.mp4' },
    })
    usePlaybackStore.setState({
      currentFrame: 45_000,
      isPlaying: true,
      seekTrigger: { frame: 45_000, timestamp: 1 },
    })

    const { result } = renderHook(() => useCreateProject())
    await act(async () => {
      await result.current.createProject(input)
    })

    // Until the new video reports a time, a tag would be coded at A's frame.
    expect(usePlaybackStore.getState().currentFrame).toBe(0)
    expect(usePlaybackStore.getState().isPlaying).toBe(false)
    expect(usePlaybackStore.getState().seekTrigger).toBeNull()
  })

  it('ends a running live capture before switching to a new file project', async () => {
    useLiveStore.setState({ status: 'running' })
    stopLiveCapture.mockImplementation(async () => {
      // Still the old project on screen while the capture winds down.
      expect(useProjectStore.getState().currentProject?.id).toBe('a')
      return { status: 'ok', data: '/projects/a/live.mp4' }
    })
    useProjectStore.setState({ currentProject: { ...created, id: 'a' } })

    const { result } = renderHook(() => useCreateProject())
    await act(async () => {
      await result.current.createProject(input)
    })

    expect(stopLiveCapture).toHaveBeenCalledTimes(1)
    expect(useLiveStore.getState().status).toBe('idle')
    expect(useProjectStore.getState().currentProject?.id).toBe('b')
  })

  it('keeps the capture a live project was created around', async () => {
    const { result } = renderHook(() => useCreateProject())
    await act(async () => {
      await result.current.createProject(input, { keepLiveCapture: true })
    })

    expect(stopLiveCapture).not.toHaveBeenCalled()
  })

  it('leaves a running capture alone when the project could not be created', async () => {
    createProject.mockResolvedValue({
      status: 'error',
      error: { type: 'Validation', message: 'already a project' },
    })

    const { result } = renderHook(() => useCreateProject())
    await act(async () => {
      await result.current.createProject(input)
    })

    expect(stopLiveCapture).not.toHaveBeenCalled()
  })
})
