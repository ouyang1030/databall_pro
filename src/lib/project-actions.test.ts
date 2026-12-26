import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '@/lib/bindings'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { stopLiveCaptureIfActive } from '@/shared/stores/liveStore'
import { loadProjectFromDir } from './project-actions'

const { openProject, checkVideoExists } = vi.hoisted(() => ({
  openProject: vi.fn(),
  checkVideoExists: vi.fn(),
}))
vi.mock('@/lib/tauri-bindings', () => ({
  commands: { openProject, checkVideoExists },
}))
vi.mock('@tauri-apps/plugin-fs', () => ({ exists: vi.fn(async () => true) }))
vi.mock('@/shared/stores/liveStore', () => ({
  stopLiveCaptureIfActive: vi.fn(async () => true),
}))

const project = (dir: string) =>
  ({
    id: dir,
    name: dir,
    projectDir: dir,
    videoPath: `${dir}/match.mp4`,
  }) as Project

describe('loadProjectFromDir with a missing video', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    useProjectStore.setState({ currentProject: null })
    // The backend serves whichever project it opened last.
    openProject.mockImplementation(async (dir: string) => ({
      status: 'ok',
      data: project(dir),
    }))
    checkVideoExists.mockResolvedValue(false)
  })

  it('keeps the project open for recovery if recording finalization failed', async () => {
    useProjectStore.setState({ currentProject: project('/a') })
    vi.mocked(stopLiveCaptureIfActive).mockResolvedValueOnce(false)
    expect(await loadProjectFromDir('/b')).toMatchObject({ status: 'error' })
    expect(openProject).not.toHaveBeenCalled()
    expect(useProjectStore.getState().currentProject?.id).toBe('/a')
  })

  it('hands the backend back to the project that stays on screen', async () => {
    useProjectStore.setState({ currentProject: project('/a') })

    const result = await loadProjectFromDir('/b')

    expect(result.status).toBe('missing-video')
    expect(useProjectStore.getState().currentProject?.projectDir).toBe('/a')
    // Otherwise every later write for /a is refused: the databases are /b's.
    expect(openProject.mock.calls.map(call => call[0])).toEqual(['/b', '/a'])
  })

  it('closes the project on screen when the backend cannot return to it', async () => {
    useProjectStore.setState({ currentProject: project('/a') })
    openProject.mockImplementation(async (dir: string) =>
      dir === '/a'
        ? { status: 'error', error: { type: 'Database', message: 'locked' } }
        : { status: 'ok', data: project(dir) }
    )

    await loadProjectFromDir('/b')

    expect(useProjectStore.getState().currentProject).toBeNull()
  })

  it('leaves the backend on the opened project when nothing was open, for relinking', async () => {
    const result = await loadProjectFromDir('/b')

    expect(result.status).toBe('missing-video')
    expect(openProject).toHaveBeenCalledTimes(1)
  })
})

describe('loadProjectFromDir switching projects', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    openProject.mockImplementation(async (dir: string) => ({
      status: 'ok',
      data: project(dir),
    }))
    checkVideoExists.mockResolvedValue(true)
    useAnnotationStore.setState({ loadAnnotations: vi.fn(async () => {}) })
    useCodeWindowStore.setState({ loadLayout: vi.fn(async () => {}) })
    useTrackingStore.setState({ loadTrackingData: vi.fn(async () => true) })
  })

  it('starts the new project at its first frame, not the old playhead', async () => {
    useProjectStore.setState({ currentProject: project('/a') })
    usePlaybackStore.setState({
      currentFrame: 45_000,
      isPlaying: true,
      seekTrigger: { frame: 45_000, timestamp: 1 },
    })

    const result = await loadProjectFromDir('/b')

    expect(result.status).toBe('opened')
    // A tag made before the new video reports a time would land here.
    expect(usePlaybackStore.getState().currentFrame).toBe(0)
    expect(usePlaybackStore.getState().seekTrigger).toBeNull()
    expect(usePlaybackStore.getState().isPlaying).toBe(false)
  })
})
