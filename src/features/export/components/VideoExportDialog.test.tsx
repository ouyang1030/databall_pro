import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { listen } from '@tauri-apps/api/event'
import { save } from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import { commands } from '@/lib/tauri-bindings'
import type { Annotation, AppError, Result } from '@/lib/bindings'
import { mockAnnotation, mockProject } from '@/test/mocks'
import { useClipPlaylistStore } from '@/features/timeline/stores/clipPlaylistStore'
import { NO_FILTER } from '@/features/timeline/utils/timelineFilter'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { VideoExportDialog } from './VideoExportDialog'

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    exportVideoRanges: vi.fn(),
    stopVideoExport: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
    getMediaUrl: vi.fn().mockResolvedValue({
      status: 'ok',
      data: 'http://127.0.0.1/video?token=t',
    }),
  },
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn() }))

const annotation = (id: string, change: Partial<Annotation>): Annotation => ({
  ...mockAnnotation,
  id,
  projectId: 'p',
  category: id,
  subcategory: null,
  label: '',
  ...change,
})
// At 25 fps: 2–4 s, 3–6 s, a moment at 20 s, and one never ended at 40 s.
const press = annotation('Press', { startFrame: 50, endFrame: 100 })
const build = annotation('Build up', { startFrame: 75, endFrame: 150 })
const throwIn = annotation('THROW IN', {
  startFrame: 500,
  endFrame: null,
  coderId: 'FIFA',
  schemeVersion: 'FIFA-event-v2',
})
const unended = annotation('Unended', { startFrame: 1000, endFrame: null })

const press_ = { startS: 2, endS: 4 }
const build_ = { startS: 3, endS: 6 }
const throwIn_ = { startS: 17, endS: 23 }

// jsdom plays nothing. As in a browser, starting tells the page so.
let isPaused = true
vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(
  () => isPaused
)
const play = vi
  .spyOn(HTMLMediaElement.prototype, 'play')
  .mockImplementation(async function (this: HTMLMediaElement) {
    if (!isPaused) return
    isPaused = false
    this.dispatchEvent(new Event('play'))
  })
const pause = vi
  .spyOn(HTMLMediaElement.prototype, 'pause')
  .mockImplementation(() => {
    isPaused = true
  })

beforeEach(() => {
  vi.clearAllMocks()
  isPaused = true
  vi.mocked(save).mockResolvedValue('/tmp/export.mp4')
  vi.mocked(commands.exportVideoRanges).mockResolvedValue({
    status: 'ok',
    data: [],
  })
  useProjectStore.setState({
    currentProject: { ...mockProject, id: 'p', videoPath: '/video.mp4' },
  })
  useAnnotationStore.setState({ annotations: [press, build, throwIn, unended] })
  useCodeWindowStore.setState({ pendingAnnotationId: null })
  usePlaybackStore.setState({
    fps: 25,
    duration: 60,
    totalFrames: 1500,
    frameIndex: null,
  })
  useTrackingStore.setState({ providerAnalysis: null })
  useUIStore.setState({ timelineFilters: {} })
  useClipPlaylistStore.setState({ playlist: null })
})

async function open(onOpenChange = vi.fn()) {
  const view = render(<VideoExportDialog open onOpenChange={onOpenChange} />)
  await screen.findByRole('region', { name: 'Preview of the clips' })
  return { ...view, onOpenChange }
}

const exportButton = () => screen.getByRole('button', { name: 'Export…' })
const cutRanges = () => vi.mocked(commands.exportVideoRanges).mock.lastCall?.[3]
async function exportVideo() {
  fireEvent.click(exportButton())
  await waitFor(() => expect(commands.exportVideoRanges).toHaveBeenCalled())
}

/** An export that ends when the test says so. */
function pendingExport() {
  let finish: (result: Result<number[], AppError>) => void = () => undefined
  vi.mocked(commands.exportVideoRanges).mockReturnValueOnce(
    new Promise(resolve => {
      finish = resolve
    })
  )
  return (result: Result<number[], AppError>) =>
    act(async () => {
      finish(result)
    })
}

describe('what is cut', () => {
  it('retries a failed preview when the video is refreshed in place', async () => {
    await open()
    const preview = () => document.querySelector('video')
    await waitFor(() => expect(preview()?.src).toContain('revision='))
    fireEvent.error(preview()!)
    expect(preview()).toBeNull()
    act(() => usePlaybackStore.getState().refreshVideoSource())
    await waitFor(() =>
      expect(preview()?.src).toContain(
        `revision=${usePlaybackStore.getState().videoRevision}`
      )
    )
  })

  it('asks where to save first, then cuts every annotation in order', async () => {
    const { onOpenChange } = await open()
    expect(screen.getByText('3 clips (00:11.0)')).toBeInTheDocument()
    expect(
      screen.getByRole('button', {
        name: /00:17.0 – 00:23.0 ?6.0 s ?THROW IN$/,
      })
    ).toBeInTheDocument()
    fireEvent.click(exportButton())
    expect(save).toHaveBeenCalled()
    expect(commands.exportVideoRanges).not.toHaveBeenCalled()
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(commands.exportVideoRanges).toHaveBeenCalledWith(
      expect.any(String),
      '/video.mp4',
      '/tmp/export.mp4',
      [press_, build_, throwIn_]
    )
  })

  it('cuts nothing without a place to save it', async () => {
    vi.mocked(save).mockResolvedValue(null)
    await open()
    fireEvent.click(exportButton())
    await act(async () => undefined)
    expect(commands.exportVideoRanges).not.toHaveBeenCalled()
    expect(exportButton()).toBeEnabled()
  })

  it('lists annotations never ended apart, for the user to choose', async () => {
    await open()
    const group = screen.getByRole('region', { name: 'Without an end frame' })
    const box = within(group).getByRole('checkbox', { name: /Unended/ })
    expect(box).not.toBeChecked()
    fireEvent.click(box)
    await exportVideo()
    expect(cutRanges()).toHaveLength(4)
    expect(cutRanges()?.at(-1)).toEqual({ startS: 37, endS: 43 })
  })

  it('cuts moments with the seconds around them the user sets', async () => {
    await open()
    fireEvent.change(screen.getByRole('spinbutton', { name: 'before' }), {
      target: { value: '0' },
    })
    fireEvent.change(screen.getByRole('spinbutton', { name: 'after' }), {
      target: { value: '0' },
    })
    await exportVideo()
    // One second at least: a moment itself has no length.
    expect(cutRanges()).toEqual([press_, build_, { startS: 20, endS: 21 }])
  })

  it('takes the seconds as they are typed', async () => {
    await open()
    const after = screen.getByRole('spinbutton', { name: 'after' })
    const type = (value: string) =>
      fireEvent.change(after, { target: { value } })
    type('')
    expect(after).toHaveDisplayValue('')
    type('5')
    expect(after).toHaveDisplayValue('5')
    expect(screen.getByText(/^00:17.0 – 00:25.0$/)).toBeInTheDocument()
    // Out of range or empty, it shows what is used once the user is done.
    type('90')
    fireEvent.blur(after)
    expect(after).toHaveDisplayValue('60')
    type('')
    fireEvent.blur(after)
    expect(after).toHaveDisplayValue('60')
  })

  it('tells how much is shown twice, and merges it', async () => {
    await open()
    expect(
      screen.getByText('1.0 s are shown more than once')
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: /^Merge/ }))
    expect(screen.queryByText(/shown more than once/)).toBeNull()
    expect(screen.getByText('2 clips (00:10.0)')).toBeInTheDocument()
    await exportVideo()
    expect(cutRanges()).toEqual([{ startS: 2, endS: 6 }, throwIn_])
  })

  it('leaves out what starts after the video, and says so', async () => {
    usePlaybackStore.setState({ duration: 10 })
    await open()
    expect(
      screen.getByText(/^2 annotations start after the end/)
    ).toBeInTheDocument()
    expect(screen.queryByText('THROW IN')).toBeNull()
    await exportVideo()
    expect(cutRanges()).toEqual([press_, build_])
  })

  it('does not call a project without clips one without annotations', async () => {
    usePlaybackStore.setState({ duration: 1 })
    await open()
    expect(screen.getByText(/^4 annotations start after/)).toBeInTheDocument()
    expect(screen.queryByText('The project has no annotations')).toBeNull()
    expect(exportButton()).toBeDisabled()
  })

  it('follows the Timeline’s filter, and the order of a playing list', async () => {
    useUIStore.setState({
      timelineFilters: { p: { ...NO_FILTER, sources: ['event'] } },
    })
    useClipPlaylistStore.setState({
      playlist: {
        projectId: 'p',
        source: { row: null, column: null },
        ids: ['THROW IN', 'Press'],
        index: 0,
        range: { start: 0, end: 1 },
      },
    })
    await open()
    expect(screen.getByText('1 clips (00:06.0)')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Playing list (2)' }))
    await exportVideo()
    expect(cutRanges()).toEqual([throwIn_, press_])
    // Merging does not keep the list's order, and says so.
    fireEvent.click(await screen.findByRole('radio', { name: 'Merge' }))
    expect(screen.getByText(/follow the order of the video/)).toBeVisible()
  })

  it('needs a clip, and a video', async () => {
    useAnnotationStore.setState({ annotations: [unended] })
    const { unmount } = await open()
    expect(exportButton()).toBeDisabled()
    unmount()
    usePlaybackStore.setState({ duration: 0 })
    render(<VideoExportDialog open onOpenChange={vi.fn()} />)
    expect(screen.getByText('The video is not loaded')).toBeInTheDocument()
  })
})

describe('the preview', () => {
  async function openPreview() {
    const view = await open()
    const video = view.baseElement.querySelector('video') as HTMLVideoElement
    await waitFor(() => expect(video.src).toContain('token=t&revision='))
    return video
  }
  /** The video plays on to `time`. */
  const reach = (video: HTMLVideoElement, time: number) => {
    video.currentTime = time
    fireEvent.timeUpdate(video)
  }
  const row = (name: RegExp) => screen.getByRole('button', { name })

  it('plays the ranges that are cut, one after another', async () => {
    const video = await openPreview()
    fireEvent.click(row(/Press$/))
    expect(video.currentTime).toBe(2)
    expect(play).toHaveBeenCalledTimes(1)
    expect(screen.getByText('1 / 3')).toBeInTheDocument()

    reach(video, 4)
    expect(video.currentTime).toBe(3)
    expect(row(/Build up$/)).toHaveAttribute('aria-current', 'true')
    reach(video, 6.1)
    expect(video.currentTime).toBe(17)
    expect(play).toHaveBeenCalledTimes(3)
    expect(pause).not.toHaveBeenCalled()
    reach(video, 23)
    expect(pause).toHaveBeenCalled()
    expect(play).toHaveBeenCalledTimes(3)
  })

  it('plays one that is left out alone', async () => {
    const video = await openPreview()
    fireEvent.click(row(/Unended$/))
    expect(video.currentTime).toBe(37)
    expect(row(/Unended$/)).toHaveAttribute('aria-current', 'true')
    expect(row(/Press$/)).not.toHaveAttribute('aria-current')
    expect(screen.getByText('0 / 3')).toBeInTheDocument()
    reach(video, 43)
    expect(pause).toHaveBeenCalled()
    expect(play).toHaveBeenCalledTimes(1)
  })

  it('goes on after a clip that ends with the video', async () => {
    usePlaybackStore.setState({ duration: 23 })
    useClipPlaylistStore.setState({
      playlist: {
        projectId: 'p',
        source: { row: null, column: null },
        ids: ['THROW IN', 'Press'],
        index: 0,
        range: { start: 0, end: 1 },
      },
    })
    const video = await openPreview()
    fireEvent.click(screen.getByRole('radio', { name: 'Playing list (2)' }))
    fireEvent.click(row(/THROW IN$/))
    expect(video.currentTime).toBe(17)
    isPaused = true
    reach(video, 23)
    expect(video.currentTime).toBe(23)
    fireEvent.ended(video)
    expect(video.currentTime).toBe(2)
    expect(row(/Press$/)).toHaveAttribute('aria-current', 'true')
  })

  it('stops where the user moves the playhead to', async () => {
    const video = await openPreview()
    fireEvent.click(row(/Press$/))
    reach(video, 50)
    expect(pause).toHaveBeenCalled()
    fireEvent.ended(video)
    expect(video.currentTime).toBe(50)
    // Started again, it plays the clip it was at.
    void video.play()
    expect(video.currentTime).toBe(2)
  })

  it('plays a merged clip for each annotation in it', async () => {
    const video = await openPreview()
    fireEvent.click(screen.getByRole('radio', { name: /^Merge/ }))
    fireEvent.click(row(/Build up$/))
    expect(video.currentTime).toBe(2)
    expect(screen.getByText('1 / 2')).toBeInTheDocument()
    expect(row(/Press$/)).toHaveAttribute('aria-current', 'true')
  })
})

describe('while it runs', () => {
  const report = (done: number) => {
    const jobId = vi.mocked(commands.exportVideoRanges).mock.lastCall?.[0]
    const handler = vi
      .mocked(listen)
      .mock.calls.filter(([name]) => name === 'video-export-progress')
      .at(-1)?.[1]
    act(() => {
      handler?.({ event: '', id: 0, payload: { jobId: 'other', done: 9 } })
      handler?.({ event: '', id: 0, payload: { jobId, done, total: 3 } })
    })
  }

  it('shows the clip it is at, then the joining', async () => {
    const finish = pendingExport()
    await open()
    await exportVideo()
    report(1)
    expect(screen.getByText('Cutting clip 2 of 3')).toBeInTheDocument()
    report(3)
    expect(screen.getByText('Merging Video...')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled()
    await finish({ status: 'ok', data: [] })
    expect(toast.success).toHaveBeenCalled()
  })

  it('stops on request and stays open', async () => {
    const finish = pendingExport()
    const { onOpenChange } = await open()
    await exportVideo()
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(commands.stopVideoExport).toHaveBeenCalledWith(
      vi.mocked(commands.exportVideoRanges).mock.lastCall?.[0]
    )
    expect(
      screen.getByRole('button', { name: 'Stopping after this clip…' })
    ).toBeDisabled()
    await finish({
      status: 'error',
      error: { type: 'Cancelled', message: 'stopped' },
    })
    expect(toast.info).toHaveBeenCalledWith('Video export cancelled')
    expect(toast.error).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(exportButton()).toBeEnabled()
  })

  it('stops when another project opens', async () => {
    const finish = pendingExport()
    await open()
    await exportVideo()
    act(() =>
      useProjectStore.setState({
        currentProject: { ...mockProject, id: 'q', videoPath: '/other.mp4' },
      })
    )
    expect(commands.stopVideoExport).toHaveBeenCalled()
    await finish({
      status: 'error',
      error: { type: 'Cancelled', message: 'stopped' },
    })
  })

  it('names the clips that failed and can leave them out', async () => {
    vi.mocked(commands.exportVideoRanges).mockResolvedValueOnce({
      status: 'ok',
      data: [1],
    })
    const { onOpenChange } = await open()
    await exportVideo()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('1 clips could not be cut')
    expect(alert).toHaveTextContent('00:03.0 – 00:06.0 Build up')
    expect(toast.success).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Leave these out' }))
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(exportButton())
    await waitFor(() => expect(cutRanges()).toEqual([press_, throwIn_]))
  })
})
