import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { basename, dirname, extname, join } from '@tauri-apps/api/path'

import { commands, type Project } from '@/lib/tauri-bindings'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { VideoTrimDialog } from './VideoTrimDialog'

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}))

vi.mock('sonner', () => ({ toast: toastMocks }))

vi.mock('@tauri-apps/api/path', () => ({
  dirname: vi.fn().mockResolvedValue('/videos'),
  extname: vi.fn().mockResolvedValue('mp4'),
  basename: vi.fn().mockResolvedValue('match.mp4'),
  join: vi.fn((...parts: string[]) => Promise.resolve(parts.join('/'))),
}))

describe('VideoTrimDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(dirname).mockResolvedValue('/videos')
    vi.mocked(extname).mockResolvedValue('mp4')
    vi.mocked(basename).mockResolvedValue('match.mp4')
    vi.mocked(join).mockImplementation((...parts: string[]) =>
      Promise.resolve(parts.join('/'))
    )
    useProjectStore.getState().setCurrentProject({
      id: 'project',
      name: 'Match',
      videoPath: '/videos/match.mp4',
      projectDir: '/project',
      schemePath: null,
    } as Project)
    useAnnotationStore.setState({ annotations: [] })
    useTrackingStore.getState().reset()
    usePlaybackStore.getState().reset()
    usePlaybackStore.getState().setVideoInfo({
      duration: 100,
      fps: 25,
      filename: 'match.mp4',
    })
    usePlaybackStore.getState().setFrameIndex({ fps: 25, count: 0, ptsMs: [] })
    usePlaybackStore.getState().setCurrentFrame(100)
    vi.mocked(commands.getMediaUrl).mockResolvedValue({
      status: 'ok',
      data: 'http://127.0.0.1/video',
    })
    vi.mocked(commands.trimVideo).mockResolvedValue({
      status: 'ok',
      data: '/videos/match_trimmed.mp4',
    })
    vi.mocked(commands.replaceFile).mockResolvedValue({
      status: 'ok',
      data: null,
    })
  })

  it('initializes from the main playhead once and preserves user edits', async () => {
    render(<VideoTrimDialog open onOpenChange={vi.fn()} />)

    const inPoint = await screen.findByDisplayValue('00:00:04.000')
    fireEvent.change(inPoint, { target: { value: '00:00:10.000' } })
    fireEvent.blur(inPoint)

    act(() => usePlaybackStore.getState().setCurrentFrame(500))

    expect(screen.getByDisplayValue('00:00:10.000')).toBeInTheDocument()
  })

  it('binds preview time updates after the asynchronous video mount', async () => {
    render(<VideoTrimDialog open onOpenChange={vi.fn()} />)

    await waitFor(() => expect(document.querySelector('video')).not.toBeNull())
    const video = document.querySelector('video') as HTMLVideoElement
    video.currentTime = 12.5
    fireEvent.timeUpdate(video)

    expect(screen.getByText('00:00:12.500')).toBeInTheDocument()
  })

  it('keeps the dialog open and reports the recoverable file when replacement fails', async () => {
    const onOpenChange = vi.fn()
    vi.mocked(commands.replaceFile).mockResolvedValue({
      status: 'error',
      error: { type: 'Io', message: 'file is locked' },
    })
    render(<VideoTrimDialog open onOpenChange={onOpenChange} />)

    fireEvent.click(await screen.findByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: 'Trim & Save' }))

    await waitFor(() => expect(commands.replaceFile).toHaveBeenCalledOnce())
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(toastMocks.success).not.toHaveBeenCalled()
    expect(toastMocks.error).toHaveBeenCalledWith(
      'The trimmed video was created, but the original could not be replaced',
      expect.objectContaining({
        description: expect.stringContaining('/videos/match_trimmed_'),
      })
    )
  })

  it.each([
    [
      'new annotation',
      () =>
        useAnnotationStore.setState({ annotations: [{ id: 'a' } as never] }),
    ],
    ['new tracking', () => useTrackingStore.setState({ hasData: true })],
    ['unresolved load', () => useTrackingStore.setState({ isLoading: true })],
    [
      'project change',
      () => useProjectStore.getState().setCurrentProject(null),
    ],
    ['new revision', () => usePlaybackStore.getState().refreshVideoSource()],
  ] as const)(
    'keeps the copy after a %s during encoding',
    async (_, change) => {
      let finish!: () => void
      vi.mocked(commands.trimVideo).mockImplementationOnce(async () => {
        await new Promise<void>(resolve => {
          finish = resolve
        })
        return { status: 'ok', data: '/videos/copy.mp4' }
      })
      render(<VideoTrimDialog open onOpenChange={vi.fn()} />)
      fireEvent.click(await screen.findByRole('checkbox'))
      fireEvent.click(screen.getByRole('button', { name: 'Trim & Save' }))
      await waitFor(() => expect(commands.trimVideo).toHaveBeenCalledOnce())
      act(() => {
        change()
        finish()
      })
      await waitFor(() => expect(toastMocks.error).toHaveBeenCalledOnce())
      expect(commands.replaceFile).not.toHaveBeenCalled()
    }
  )

  it('only offers MP4 copies for WebM input', async () => {
    useProjectStore.getState().setCurrentProject({
      ...useProjectStore.getState().currentProject!,
      videoPath: '/videos/match.webm',
    })
    vi.mocked(extname).mockResolvedValue('webm')
    vi.mocked(basename).mockResolvedValue('match.webm')
    render(<VideoTrimDialog open onOpenChange={vi.fn()} />)
    expect(await screen.findByRole('checkbox')).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Trim & Save' }))
    await waitFor(() => expect(commands.trimVideo).toHaveBeenCalledOnce())
    expect(vi.mocked(commands.trimVideo).mock.calls[0]?.[3]).toMatch(
      /match_trimmed_\d+\.mp4$/
    )
  })

  it('builds the trim destination with the host path API', async () => {
    useProjectStore.getState().setCurrentProject({
      id: 'project',
      name: 'Match',
      videoPath: String.raw`C:\videos\match.mp4`,
      projectDir: String.raw`C:\project`,
      schemePath: null,
    } as Project)
    vi.mocked(dirname).mockResolvedValue(String.raw`C:\videos`)
    vi.mocked(join).mockImplementation((...parts: string[]) =>
      Promise.resolve(parts.join('\\'))
    )
    render(<VideoTrimDialog open onOpenChange={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: 'Trim & Save' }))

    await waitFor(() => expect(commands.trimVideo).toHaveBeenCalledOnce())
    expect(commands.trimVideo).toHaveBeenCalledWith(
      String.raw`C:\videos\match.mp4`,
      4,
      100,
      expect.stringMatching(/^C:\\videos\\match_trimmed_\d+\.mp4$/)
    )
  })

  it('reloads an in-place replacement after it is published', async () => {
    const onOpenChange = vi.fn()
    render(<VideoTrimDialog open onOpenChange={onOpenChange} />)

    fireEvent.click(await screen.findByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: 'Trim & Save' }))

    await waitFor(() => expect(commands.replaceFile).toHaveBeenCalledOnce())
    expect(usePlaybackStore.getState().videoRevision).toBe(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  // Annotations are frame numbers and tracking sync is an offset on this
  // video's timeline; a replacement starting at the in point shifts the video
  // under all of them by that much.
  it.each([
    [
      'annotations',
      () =>
        useAnnotationStore.setState({ annotations: [{ id: 'a' } as never] }),
    ],
    ['tracking data', () => useTrackingStore.setState({ hasData: true })],
    ['a tracking sync', () => useTrackingStore.setState({ syncOffset: 1.2 })],
  ])(
    'only saves a copy when the project has %s on this video',
    async (_, arrange) => {
      arrange()
      render(<VideoTrimDialog open onOpenChange={vi.fn()} />)

      const overwrite = await screen.findByRole('checkbox')
      expect(overwrite).toBeDisabled()
      expect(screen.getByText(/would no longer line up/)).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Trim & Save' }))
      await waitFor(() => expect(commands.trimVideo).toHaveBeenCalledOnce())
      expect(vi.mocked(commands.trimVideo).mock.calls[0]?.[3]).toMatch(
        /match_trimmed_/
      )
      expect(commands.replaceFile).not.toHaveBeenCalled()
    }
  )
})
