import { render, screen, fireEvent, act } from '@testing-library/react'
import { VideoPanel } from './VideoPanel'
import { useUIStore } from '@/shared/stores/uiStore'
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

// Mock stores
const mockPlaybackStore = {
  isPlaying: false,
  playbackSpeed: 1,
  fps: 25,
  currentFrame: 100,
  setPlaying: vi.fn(),
  setPlaybackSpeed: vi.fn(),
  setCurrentFrame: vi.fn(),
  setVideoInfo: vi.fn(),
  seekTrigger: null,
  stepForward: vi.fn(),
  stepBackward: vi.fn(),
  seekToFrame: vi.fn(),
}

vi.mock('@/shared/stores/playbackStore', () => ({
  usePlaybackStore: (selector: any) => selector(mockPlaybackStore),
}))

// Mock context menu
const mockShowContextMenu = vi.fn()
vi.mock('@/lib/context-menu', () => ({
  showContextMenu: (items: any[]) => mockShowContextMenu(items),
}))

// Mock VideoTrimDialog to avoid complexity
vi.mock('./VideoTrimDialog', () => ({
  VideoTrimDialog: ({ open }: { open: boolean }) =>
    open ? <div data-testid="trim-dialog">Trim Dialog</div> : null,
}))

// Mock Project Store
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
}))

describe('VideoPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(mockPlaybackStore.setPlaying).mockClear()
  })

  it('renders video element when project is open', () => {
    render(<VideoPanel />)
    expect(screen.getByTestId('video-player-file')).toBeInTheDocument()
    expect(screen.getByText('1x')).toBeInTheDocument()
  })

  it('triggers native context menu with correct options', async () => {
    render(<VideoPanel />)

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
    render(<VideoPanel />)
    const container = screen.getByTestId('video-player-file').parentElement
    if (!container) throw new Error('Container not found')

    fireEvent.contextMenu(container)

    // Find trim item and trigger action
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

  describe('playback shortcuts', () => {
    let play: ReturnType<typeof vi.spyOn>

    // `videoSrc` is resolved through getMediaUrl, and the keydown listener is
    // only attached once it lands — render, then let the microtask flush.
    async function renderWithSource() {
      render(<VideoPanel />)
      await act(async () => {})
    }

    beforeEach(() => {
      play = vi
        .spyOn(HTMLMediaElement.prototype, 'play')
        .mockResolvedValue(undefined)
      useUIStore.setState({ commandPaletteOpen: false })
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
