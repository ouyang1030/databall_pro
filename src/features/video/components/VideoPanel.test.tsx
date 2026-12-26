import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { commands } from '@/lib/tauri-bindings'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowBridgeStore } from '@/shared/stores/codeWindowBridgeStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import type { CodeButton } from '@/lib/bindings'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { VideoPanel } from './VideoPanel'
import { useUIStore } from '@/shared/stores/uiStore'
import { useLiveStore } from '@/shared/stores/liveStore'
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

// Mock dependencies
vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: (path: string) => `asset://${path}`,
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
  },
}))

const frameIndexMock = vi.hoisted(() => ({
  current: null as { fps: number; count: number; ptsMs: number[] } | null,
}))
vi.mock('@/hooks/useFrameIndex', () => ({
  useFrameIndex: () => frameIndexMock.current,
}))

const mockPlaybackStore = {
  isPlaying: false,
  playbackSpeed: 1,
  fps: 30,
  currentFrame: 100,
  totalFrames: 3000,
  duration: 100,
  videoRevision: 0,
  refreshVideoSource: vi.fn(),
  setPlaying: vi.fn(),
  setPlaybackSpeed: vi.fn(),
  setCurrentFrame: vi.fn(),
  setVideoInfo: vi.fn(),
  setFrameIndex: vi.fn(),
  seekTrigger: null,
  stepForward: vi.fn(),
  stepBackward: vi.fn(),
  seekToFrame: vi.fn(),
}

vi.mock('@/shared/stores/playbackStore', () => ({
  usePlaybackStore: Object.assign(
    (selector: any) => selector(mockPlaybackStore),
    { getState: () => mockPlaybackStore }
  ),
}))

const mockShowContextMenu = vi.fn()
vi.mock('@/lib/context-menu', () => ({
  showContextMenu: (items: any[]) => mockShowContextMenu(items),
}))

// Mock VideoTrimDialog to avoid complexity
vi.mock('./VideoTrimDialog', () => ({
  VideoTrimDialog: ({ open }: { open: boolean }) =>
    open ? <div data-testid="trim-dialog">Trim Dialog</div> : null,
}))

const mockProjectStore = {
  currentProject: {
    id: 'p1',
    name: 'Test Project',
    videoPath: '/path/to/video.mp4',
    projectDir: '/path/to/project',
  },
}

vi.mock('@/shared/stores/projectStore', () => ({
  useProjectStore: (selector: any) => selector(mockProjectStore),
  captureProjectGuard: () => () => true,
}))

describe('VideoPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useLiveStore.getState().reset()
    vi.mocked(mockPlaybackStore.setPlaying).mockClear()
  })

  async function renderAndFlush() {
    render(<VideoPanel />)
    await act(async () => {})
  }

  it.each([
    [25, 0, 60, 1500],
    [30, 600, 10, 18300],
    [50, 0, 60, 3000],
  ])(
    'uses the recorded clock at %i fps after %i seconds',
    async (fps, elapsed, time, frame) => {
      useLiveStore.getState().setSession('', '/recording.mp4', fps, elapsed)
      await renderAndFlush()
      const video = screen.getByTestId('video-player-live') as HTMLVideoElement
      video.currentTime = time
      fireEvent.timeUpdate(video)
      expect(mockPlaybackStore.setCurrentFrame).toHaveBeenCalledWith(
        frame,
        (time + elapsed) * 1000
      )
    }
  )

  it('resolves saved live tags after reopening once the index and last write are ready', async () => {
    frameIndexMock.current = { fps: 25, count: 3, ptsMs: [0, 40, 80] }
    const reload = vi
      .spyOn(useAnnotationStore.getState(), 'loadAnnotations')
      .mockResolvedValue(undefined)
    vi.mocked(commands.resolveLiveTagFrames).mockResolvedValueOnce({
      status: 'ok',
      data: true,
    })
    useCodeWindowBridgeStore.getState().startWrite()
    await renderAndFlush()
    expect(commands.resolveLiveTagFrames).not.toHaveBeenCalled()
    await act(async () => useCodeWindowBridgeStore.getState().endWrite())
    expect(commands.resolveLiveTagFrames).toHaveBeenCalledWith(
      '/path/to/project',
      '/path/to/video.mp4'
    )
    expect(reload).toHaveBeenCalledWith('/path/to/project', 'p1')
    reload.mockRestore()
    frameIndexMock.current = null
  })

  it('keeps the live error and recording controls visible after playback fails', async () => {
    useLiveStore.getState().setSession('', '/recording.mp4')
    await renderAndFlush()
    act(() => useLiveStore.getState().setError('Preview lost'))
    expect(screen.getByText('Preview lost')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Stop recording' })
    ).toBeInTheDocument()
    expect(useLiveStore.getState().recordingPath).toBe('/recording.mp4')
  })

  it('renders video element when project is open', async () => {
    await renderAndFlush()
    expect(screen.getByTestId('video-player-file')).toBeInTheDocument()
    expect(screen.getByText('1x')).toBeInTheDocument()
  })

  it('triggers native context menu with correct options', async () => {
    await renderAndFlush()

    const container = screen.getByTestId('video-player-file').parentElement
    if (!container) throw new Error('Container not found')

    fireEvent.contextMenu(container)

    expect(mockShowContextMenu).toHaveBeenCalledTimes(1)
    const items = mockShowContextMenu.mock.calls[0]![0]

    // Verify menu structure
    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Play', id: 'play-pause' }),
        expect.objectContaining({ id: 'loop' }),
        expect.objectContaining({ label: 'Picture in Picture' }),
        expect.objectContaining({ label: 'Mute' }),
        expect.objectContaining({ label: 'Trim Video...', id: 'trim' }),
      ])
    )
  })

  it('opens trim dialog when trim action is triggered', async () => {
    await renderAndFlush()
    const container = screen.getByTestId('video-player-file').parentElement
    if (!container) throw new Error('Container not found')

    fireEvent.contextMenu(container)

    const items = mockShowContextMenu.mock.calls[0]![0]
    const trimItem = items.find((i: any) => i.id === 'trim')

    expect(trimItem).toBeDefined()
    // The trim action calls setState; wrap in act so React's render pipeline
    // settles before the assertion below kicks in.
    await act(async () => {
      trimItem.action()
    })

    expect(await screen.findByTestId('trim-dialog')).toBeInTheDocument()
  })

  it('uses the 30 fps fallback until the frame index is available', async () => {
    await renderAndFlush()
    const video = screen.getByTestId('video-player-file')
    Object.defineProperty(video, 'duration', {
      configurable: true,
      value: 10,
    })

    fireEvent.loadedMetadata(video)

    expect(mockPlaybackStore.setVideoInfo).toHaveBeenCalledWith(
      expect.objectContaining({ fps: 30, totalFrames: 300 })
    )
  })

  it('does not repeat an old seek when the frame index arrives later', async () => {
    mockPlaybackStore.seekTrigger = { frame: 300, timestamp: 1 } as never
    try {
      const { rerender } = render(<VideoPanel />)
      await act(async () => {})
      const video = screen.getByTestId<HTMLVideoElement>('video-player-file')
      mockPlaybackStore.seekTrigger = { frame: 300, timestamp: 2 } as never
      rerender(<VideoPanel />)
      expect(video.currentTime).toBeCloseTo(10, 1)

      // The user plays on; minutes later the index build finishes.
      video.currentTime = 50
      frameIndexMock.current = { fps: 25, count: 0, ptsMs: [] }
      rerender(<VideoPanel />)

      expect(video.currentTime).toBe(50)
    } finally {
      mockPlaybackStore.seekTrigger = null
      frameIndexMock.current = null
    }
  })

  it('plays and pauses on request, each request once', async () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockResolvedValue(undefined)
    const pause = vi
      .spyOn(HTMLMediaElement.prototype, 'pause')
      .mockImplementation(() => {})
    const store = mockPlaybackStore as typeof mockPlaybackStore & {
      playRequest: { playing: boolean; timestamp: number } | null
    }
    try {
      const { rerender } = render(<VideoPanel />)
      await act(async () => {})
      const video = screen.getByTestId<HTMLVideoElement>('video-player-file')
      store.playRequest = { playing: true, timestamp: 1 }
      rerender(<VideoPanel />)
      rerender(<VideoPanel />)
      expect(play).toHaveBeenCalledTimes(1)

      Object.defineProperty(video, 'paused', {
        configurable: true,
        value: false,
      })
      store.playRequest = { playing: false, timestamp: 2 }
      rerender(<VideoPanel />)
      expect(pause).toHaveBeenCalledTimes(1)
      // Already playing: a request to play changes nothing.
      store.playRequest = { playing: true, timestamp: 3 }
      rerender(<VideoPanel />)
      expect(play).toHaveBeenCalledTimes(1)
    } finally {
      store.playRequest = null
      play.mockRestore()
      pause.mockRestore()
    }
  })

  it('reports an unknown length for a video with no duration metadata', async () => {
    await renderAndFlush()
    const video = screen.getByTestId('video-player-file')
    // What a recorder-written WebM reports before any frame index exists.
    Object.defineProperty(video, 'duration', {
      configurable: true,
      value: Infinity,
    })

    fireEvent.loadedMetadata(video)

    expect(mockPlaybackStore.setVideoInfo).toHaveBeenCalledWith(
      expect.objectContaining({ duration: 0, totalFrames: 0 })
    )
  })

  it('cancels the active video-frame callback when the player unmounts', () => {
    const requestVideoFrameCallback = vi.fn().mockReturnValue(7)
    const cancelVideoFrameCallback = vi.fn()
    Object.defineProperties(HTMLVideoElement.prototype, {
      requestVideoFrameCallback: {
        configurable: true,
        value: requestVideoFrameCallback,
      },
      cancelVideoFrameCallback: {
        configurable: true,
        value: cancelVideoFrameCallback,
      },
    })
    mockPlaybackStore.isPlaying = true

    const { unmount } = render(<VideoPanel />)
    unmount()

    expect(requestVideoFrameCallback).toHaveBeenCalledOnce()
    expect(cancelVideoFrameCallback).toHaveBeenCalledWith(7)
    mockPlaybackStore.isPlaying = false
    delete (HTMLVideoElement.prototype as Partial<HTMLVideoElement>)
      .requestVideoFrameCallback
    delete (HTMLVideoElement.prototype as Partial<HTMLVideoElement>)
      .cancelVideoFrameCallback
  })

  describe('playback shortcuts', () => {
    let play: ReturnType<typeof vi.spyOn>

    // `videoSrc` is resolved through getMediaUrl, and the keydown listener is
    // only attached once it lands — render, then let the microtask flush.
    async function renderWithSource() {
      await renderAndFlush()
    }

    beforeEach(() => {
      play = vi
        .spyOn(HTMLMediaElement.prototype, 'play')
        .mockResolvedValue(undefined)
      useUIStore.setState({ commandPaletteOpen: false })
      useAnnotationRetagStore.setState({ session: null })
      useCodeWindowStore.setState({ shortcuts: {} })
    })

    afterEach(() => {
      play.mockRestore()
      useUIStore.setState({ commandPaletteOpen: false })
    })

    it('plays on a bare K', async () => {
      await renderWithSource()

      fireEvent.keyDown(document.body, { code: 'KeyK' })

      expect(play).toHaveBeenCalled()
    })

    it.each(['k', 'j', 'l'])(
      'reserves bound %s for draft selection and restores playback after cancel',
      async key => {
        await renderWithSource()
        act(() => {
          useCodeWindowStore.setState({
            shortcuts: {
              [key]: { id: 'tag', buttonType: 'tag' } as CodeButton,
            },
          })
          useAnnotationRetagStore.setState({
            session: {
              id: 'r',
              projectId: 'p',
              projectDir: '/project',
              annotationId: 'a',
              originalTag: { category: 'A', subcategory: null, label: 'A' },
              draftButtonId: null,
              draftTag: null,
              originalTeam: null,
              draftTeam: null,
              phase: 'choosing',
            },
          })
        })
        fireEvent.keyDown(document.body, {
          key,
          code: `Key${key.toUpperCase()}`,
        })
        expect(play).not.toHaveBeenCalled()
        expect(mockPlaybackStore.seekToFrame).not.toHaveBeenCalled()
        act(() => useAnnotationRetagStore.getState().cancel())
        fireEvent.keyDown(document.body, {
          key,
          code: `Key${key.toUpperCase()}`,
        })
        if (key === 'k') expect(play).toHaveBeenCalled()
        else expect(mockPlaybackStore.seekToFrame).toHaveBeenCalled()
      }
    )

    // ⌘K/Ctrl+K opens the command palette. The handler matched on `e.code`
    // alone, so the same keystroke also started playback behind the palette.
    it.each([
      ['metaKey', { metaKey: true }],
      ['ctrlKey', { ctrlKey: true }],
      ['altKey', { altKey: true }],
    ])('ignores K held with %s', async (_name, modifier) => {
      await renderWithSource()

      fireEvent.keyDown(document.body, { code: 'KeyK', ...modifier })

      expect(play).not.toHaveBeenCalled()
    })

    it.each(['ArrowLeft', 'ArrowRight'])(
      'leaves %s to the Code Window while it nudges a selection',
      async key => {
        await renderWithSource()
        act(() => {
          useCodeWindowStore.setState({
            isEditMode: true,
            selectedButtonIds: ['tag'],
          })
        })
        mockPlaybackStore.setCurrentFrame.mockClear()

        const notPrevented = fireEvent.keyDown(document.body, {
          key,
          code: key,
        })

        expect(notPrevented).toBe(true)
        expect(mockPlaybackStore.setCurrentFrame).not.toHaveBeenCalled()

        act(() => useCodeWindowStore.getState().setEditMode(false))
        expect(fireEvent.keyDown(document.body, { key, code: key })).toBe(false)
        expect(mockPlaybackStore.setCurrentFrame).toHaveBeenCalled()
      }
    )

    it('ignores Space while the command palette owns the keyboard', async () => {
      await renderWithSource()
      act(() => {
        useUIStore.setState({ commandPaletteOpen: true })
      })

      fireEvent.keyDown(document.body, { code: 'Space' })

      expect(play).not.toHaveBeenCalled()
    })
  })
})
