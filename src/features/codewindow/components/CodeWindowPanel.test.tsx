import {
  render,
  renderHook,
  screen,
  fireEvent,
  cleanup,
  act,
  waitFor,
} from '@testing-library/react'
import { Toaster } from 'sonner'
import { emitLayoutChanged } from '@/lib/cross-window-sync'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const {
  mockEmitTogglePlayback,
  mockEmitStepFrame,
  mockEmitEmbed,
  mockClose,
  mockOpenCodeWindow,
  codeWindowState,
  projectState,
  annotationState,
} = vi.hoisted(() => {
  const codeWindowState: Record<string, any> = {
    layout: { version: '1.0', buttons: [] },
    isEditMode: false,
    pendingButtonId: null,
    pendingAnnotationId: null,
    isLoading: false,
    isDirty: false,
    loadLayout: vi.fn().mockResolvedValue(undefined),
    saveLayout: vi.fn().mockResolvedValue(undefined),
    setLayout: vi.fn(),
    setEditMode: vi.fn(),
    addButton: vi.fn(),
    selectButton: vi.fn(),
    setPending: vi.fn(),
    clearPending: vi.fn(),
    selectedButtonId: null,
    selectedButtonIds: [],
    targetCodes: null,
    duplicateShortcuts: [],
    shortcuts: {},
    deleteSelectedButtons: vi.fn(),
    nudgeSelectedButtons: vi.fn(),
  }
  const projectState = {
    currentProject: {
      id: 'p1',
      name: 'Test',
      projectDir: '/proj',
      videoPath: '/v.mp4',
    } as any,
  }
  return {
    mockEmitTogglePlayback: vi.fn(),
    mockEmitStepFrame: vi.fn(),
    mockEmitEmbed: vi.fn().mockResolvedValue(undefined),
    mockClose: vi.fn().mockResolvedValue(undefined),
    mockOpenCodeWindow: vi.fn().mockResolvedValue(undefined),
    codeWindowState,
    projectState,
    annotationState: {
      selectedAnnotationId: 'ann-1',
      addAnnotation: vi.fn(),
      updateAnnotation: vi.fn(),
      deleteAnnotation: vi.fn().mockResolvedValue(undefined),
    },
  }
})

vi.mock('@/lib/cross-window-sync', () => ({
  onCodeWindowResult: vi.fn().mockResolvedValue(vi.fn()),
  onCodeWindowSnapshot: vi.fn().mockResolvedValue(vi.fn()),
  emitCodeWindowRequest: vi.fn().mockResolvedValue(undefined),
  onPlaybackSync: vi.fn().mockResolvedValue(vi.fn()),
  emitAnnotationChanged: vi.fn(),
  emitLayoutChanged: vi.fn(),
  emitTogglePlayback: (...args: any[]) => mockEmitTogglePlayback(...args),
  emitStepFrame: (...args: any[]) => mockEmitStepFrame(...args),
  emitEmbedCodeWindow: (...args: any[]) => mockEmitEmbed(...args),
}))

vi.mock('@/lib/code-window', () => ({
  openCodeWindow: (...args: any[]) => mockOpenCodeWindow(...args),
}))

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    setTitle: vi.fn().mockResolvedValue(undefined),
    setAlwaysOnTop: vi.fn().mockResolvedValue(undefined),
    close: (...args: any[]) => mockClose(...args),
    onCloseRequested: vi.fn().mockResolvedValue(vi.fn()),
  }),
}))

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), error: vi.fn() },
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, opts?: any) => opts?.defaultValue ?? k,
  }),
}))

vi.mock('./ButtonPropertiesPanel', () => ({
  ButtonPropertiesPanel: () => <div data-testid="properties-panel" />,
}))

vi.mock('@/shared/stores/codeWindowStore', () => {
  const fn: any = (selector: any) => selector(codeWindowState)
  fn.getState = () => codeWindowState
  return {
    useCodeWindowStore: fn,
    layoutOwnsArrowKeys: () =>
      codeWindowState.isEditMode &&
      codeWindowState.selectedButtonIds.length > 0,
  }
})

vi.mock('@/shared/stores/projectStore', () => {
  const fn: any = (selector: any) => selector(projectState)
  fn.getState = () => projectState
  fn.subscribe = () => vi.fn()
  return { useProjectStore: fn }
})

vi.mock('@/shared/stores/annotationStore', () => ({
  useAnnotationStore: {
    getState: () => annotationState,
  },
}))

vi.mock('@/shared/stores/playbackStore', () => ({
  usePlaybackStore: {
    getState: () => ({
      currentFrame: 0,
      isPlaying: false,
      setCurrentFrame: vi.fn(),
      setPlaying: vi.fn(),
    }),
  },
}))

vi.mock('../defaultLayout', () => ({
  DEFAULT_CODE_WINDOW_LAYOUT: { version: '1.0', buttons: [] },
}))

vi.mock('../tacticalPhasesLayout', () => ({
  TACTICAL_PHASES_LAYOUT: { version: '1.0', buttons: [] },
}))

import { CodeWindowPanel } from './CodeWindowPanel'
import userEvent from '@testing-library/user-event'
import { commands } from '@/lib/tauri-bindings'
import { FIFA_EVENT_TYPES, FIFA_QUALIFIERS } from '../fifaBuiltins'
import { useAnnotationEditing } from '@/features/annotation/hooks/useAnnotationEditing'
import { useUIStore } from '@/shared/stores/uiStore'
import { mockAnalysis } from '@/test/mocks'

describe('CodeWindowPanel keyboard controls', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    codeWindowState.isEditMode = false
    codeWindowState.layout = { version: '1.0', buttons: [] }
    codeWindowState.selectedButtonIds = []
    projectState.currentProject = {
      id: 'p1',
      name: 'Test',
      projectDir: '/proj',
      videoPath: '/v.mp4',
    } as any
  })

  afterEach(() => {
    cleanup()
  })

  it('sends the embed choice before closing the standalone window', async () => {
    let finish!: () => void
    mockEmitEmbed.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          finish = resolve
        })
    )
    render(<CodeWindowPanel />)
    fireEvent.click(screen.getByTitle('Embed into Pitch Panel'))
    expect(mockEmitEmbed).toHaveBeenCalledWith(true)
    expect(mockClose).not.toHaveBeenCalled()
    await act(async () => finish())
    await waitFor(() => expect(mockClose).toHaveBeenCalledTimes(1))
  })

  it('keeps the standalone window available if the embed notification fails', async () => {
    mockEmitEmbed.mockRejectedValueOnce(new Error('Transport unavailable'))
    render(<CodeWindowPanel />)
    await act(async () =>
      fireEvent.click(screen.getByTitle('Embed into Pitch Panel'))
    )
    expect(mockClose).not.toHaveBeenCalled()
  })

  it('retains the embedding choice when detaching fails', async () => {
    useUIStore.getState().setCodeWindowEmbedded(true)
    mockOpenCodeWindow.mockRejectedValueOnce(new Error('Cannot open window'))
    render(<CodeWindowPanel embedded />)
    await act(async () =>
      fireEvent.click(screen.getByTitle('Detach to Separate Window'))
    )
    expect(mockOpenCodeWindow).toHaveBeenCalledTimes(1)
    expect(useUIStore.getState().codeWindowEmbedded).toBe(true)
  })

  it('emits togglePlayback on Space key', () => {
    render(<CodeWindowPanel />)
    fireEvent.keyDown(window, { code: 'Space' })
    expect(mockEmitTogglePlayback).toHaveBeenCalledTimes(1)
  })

  it('emits stepFrame backward on ArrowLeft', () => {
    render(<CodeWindowPanel />)
    fireEvent.keyDown(window, { code: 'ArrowLeft' })
    expect(mockEmitStepFrame).toHaveBeenCalledWith('backward')
  })

  it('emits stepFrame forward on ArrowRight', () => {
    render(<CodeWindowPanel />)
    fireEvent.keyDown(window, { code: 'ArrowRight' })
    expect(mockEmitStepFrame).toHaveBeenCalledWith('forward')
  })

  it('does not emit on Space when target is an input', () => {
    render(<CodeWindowPanel />)
    const input = document.createElement('input')
    document.body.appendChild(input)
    const event = new KeyboardEvent('keydown', { code: 'Space', bubbles: true })
    Object.defineProperty(event, 'target', { value: input })
    window.dispatchEvent(event)
    expect(mockEmitTogglePlayback).not.toHaveBeenCalled()
    document.body.removeChild(input)
  })

  it('does not emit on ArrowLeft when target is a textarea', () => {
    render(<CodeWindowPanel />)
    const textarea = document.createElement('textarea')
    document.body.appendChild(textarea)
    const event = new KeyboardEvent('keydown', {
      code: 'ArrowLeft',
      bubbles: true,
    })
    Object.defineProperty(event, 'target', { value: textarea })
    window.dispatchEvent(event)
    expect(mockEmitStepFrame).not.toHaveBeenCalled()
    document.body.removeChild(textarea)
  })

  it('does not emit on unrelated keys', () => {
    render(<CodeWindowPanel />)
    fireEvent.keyDown(window, { code: 'KeyA' })
    expect(mockEmitTogglePlayback).not.toHaveBeenCalled()
    expect(mockEmitStepFrame).not.toHaveBeenCalled()
  })

  it('shows empty state when no project', () => {
    projectState.currentProject = null
    render(<CodeWindowPanel />)
    expect(
      screen.getByText('Open a project to use Code Window')
    ).toBeInTheDocument()
  })
})

describe('Code Window and timeline shortcut separation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    codeWindowState.isEditMode = true
    codeWindowState.selectedButtonIds = []
    codeWindowState.layout = {
      version: '1.0',
      buttons: [
        {
          id: 'header',
          label: 'Header',
          buttonType: 'text',
          color: '#fff',
          x: 0,
          y: 0,
          width: 10,
          height: 10,
        },
        {
          id: 'tag',
          label: 'Tag',
          buttonType: 'tag',
          color: '#fff',
          x: 10,
          y: 10,
          width: 10,
          height: 10,
        },
      ],
    }
    codeWindowState.selectButton = vi.fn((id: string) => {
      codeWindowState.selectedButtonIds = [id]
    })
    codeWindowState.deleteSelectedButtons = vi.fn(() => {
      codeWindowState.layout.buttons = codeWindowState.layout.buttons.filter(
        (button: { id: string }) =>
          !codeWindowState.selectedButtonIds.includes(button.id)
      )
      codeWindowState.selectedButtonIds = []
    })
    projectState.currentProject = { id: 'p1', projectDir: '/proj' }
    annotationState.selectedAnnotationId = 'ann-1'
  })

  afterEach(() => cleanup())

  describe.each(['annotation first', 'layout first'])(
    '%s listener registration',
    order => {
      it.each([
        ['Header', 'Delete'],
        ['Header', 'Backspace'],
        ['Tag', 'Delete'],
        ['Tag', 'Backspace'],
      ])('deletes only the selected %s on %s', (label, key) => {
        if (order === 'annotation first') {
          renderHook(() => useAnnotationEditing())
          render(<CodeWindowPanel embedded />)
        } else {
          render(<CodeWindowPanel embedded />)
          renderHook(() => useAnnotationEditing())
        }

        fireEvent.click(screen.getByRole('button', { name: label }))
        fireEvent.keyDown(window, { key })

        expect(codeWindowState.deleteSelectedButtons).toHaveBeenCalledTimes(1)
        expect(
          codeWindowState.layout.buttons.map(
            (button: { label: string }) => button.label
          )
        ).toEqual([label === 'Header' ? 'Tag' : 'Header'])
        expect(annotationState.deleteAnnotation).not.toHaveBeenCalled()
        expect(annotationState.selectedAnnotationId).toBe('ann-1')
      })
    }
  )
})

describe('CodeWindowPanel edit mode alignments', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    projectState.currentProject = {
      id: 'p1',
      name: 'Test',
      projectDir: '/proj',
      videoPath: '/v.mp4',
    } as any
    codeWindowState.isEditMode = true
    codeWindowState.selectedButtonIds = ['b1', 'b2']
    codeWindowState.layout = {
      version: '1.0',
      buttons: [
        {
          id: 'b1',
          label: 'B1',
          x: 10,
          y: 10,
          width: 10,
          height: 10,
          color: '#f00',
          category: 'A',
          subcategory: null,
          parentId: null,
          shortcut: null,
          zIndex: 0,
        },
        {
          id: 'b2',
          label: 'B2',
          x: 20,
          y: 20,
          width: 10,
          height: 10,
          color: '#0f0',
          category: 'B',
          subcategory: null,
          parentId: null,
          shortcut: null,
          zIndex: 0,
        },
      ],
    }
  })

  it('renders alignment menu when multiple buttons are selected', () => {
    render(<CodeWindowPanel />)
    expect(screen.getByText('Align / Tidy')).toBeInTheDocument()
    expect(screen.getByText('2')).toBeInTheDocument()
  })

  it('triggers deleteSelectedButtons on Backspace in edit mode', () => {
    codeWindowState.deleteSelectedButtons = vi.fn()
    render(<CodeWindowPanel />)
    fireEvent.keyDown(window, { key: 'Backspace' })
    expect(codeWindowState.deleteSelectedButtons).toHaveBeenCalledTimes(1)
  })
  it.each([
    ['ArrowLeft', {}, -0.25, 0],
    ['ArrowRight', {}, 0.25, 0],
    ['ArrowUp', {}, 0, -0.25],
    ['ArrowDown', {}, 0, 0.25],
    ['ArrowRight', { shiftKey: true }, 1, 0],
    ['ArrowUp', { shiftKey: true }, 0, -1],
  ])(
    'nudges the selection on %s %o instead of stepping frames',
    (key, modifier, dx, dy) => {
      render(<CodeWindowPanel />)
      fireEvent.keyDown(window, { key, code: key, ...modifier })
      expect(codeWindowState.nudgeSelectedButtons).toHaveBeenCalledWith(
        dx,
        dy,
        false
      )
      expect(mockEmitStepFrame).not.toHaveBeenCalled()
    }
  )

  it('folds a held arrow key into the previous nudge', () => {
    render(<CodeWindowPanel />)
    fireEvent.keyDown(window, { key: 'ArrowDown', repeat: true })
    expect(codeWindowState.nudgeSelectedButtons).toHaveBeenCalledWith(
      0,
      0.25,
      true
    )
  })

  it.each([{ metaKey: true }, { ctrlKey: true }, { altKey: true }])(
    'leaves arrows held with %o alone',
    modifier => {
      render(<CodeWindowPanel />)
      fireEvent.keyDown(window, { key: 'ArrowRight', ...modifier })
      expect(codeWindowState.nudgeSelectedButtons).not.toHaveBeenCalled()
    }
  )

  it('keeps stepping frames in Edit mode when nothing is selected', () => {
    codeWindowState.selectedButtonIds = []
    render(<CodeWindowPanel />)
    fireEvent.keyDown(window, { key: 'ArrowRight', code: 'ArrowRight' })
    expect(codeWindowState.nudgeSelectedButtons).not.toHaveBeenCalled()
    expect(mockEmitStepFrame).toHaveBeenCalledWith('forward')
  })
})

describe('CodeWindowPanel linked qualifier buttons', () => {
  const button = (id: string, label: string, extra: object = {}) => ({
    id,
    label,
    color: '#123456',
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    category: label,
    subcategory: null,
    parentId: null,
    shortcut: null,
    zIndex: 0,
    ...extra,
  })
  const linked = (id: string, label: string, codes: string[] | null) =>
    button(id, label, {
      category: '',
      buttonType: 'qualifier',
      qualifierGroup: 'Group',
      linkedCodes: codes,
    })

  beforeEach(() => {
    codeWindowState.layout = {
      version: '1.0',
      buttons: [
        button('goal', 'GOAL'),
        button('throw', 'THROW IN'),
        linked('scorer', 'Ana', ['GOAL']),
        linked('completion', 'Complete', ['THROW IN']),
        linked('free', 'Free', null),
      ],
    }
  })
  afterEach(() => {
    codeWindowState.layout = { version: '1.0', buttons: [] }
    codeWindowState.isEditMode = false
    codeWindowState.selectedButtonIds = []
    codeWindowState.targetCodes = null
  })
  const shown = () =>
    ['GOAL', 'THROW IN', 'Ana', 'Complete', 'Free'].filter(
      label => screen.queryByText(label) !== null
    )

  it('shows them for the target’s codes in Use mode', () => {
    codeWindowState.isEditMode = false
    codeWindowState.targetCodes = ['GOAL']
    const { rerender } = render(<CodeWindowPanel />)
    expect(shown()).toEqual(['GOAL', 'THROW IN', 'Ana', 'Free'])
    codeWindowState.targetCodes = ['THROW IN']
    rerender(<CodeWindowPanel />)
    expect(shown()).toEqual(['GOAL', 'THROW IN', 'Complete', 'Free'])
    codeWindowState.targetCodes = null
    rerender(<CodeWindowPanel />)
    expect(shown()).toEqual(['GOAL', 'THROW IN', 'Free'])
  })

  it('shows them for the selected code button in Edit mode', () => {
    codeWindowState.isEditMode = true
    codeWindowState.selectedButtonIds = ['goal']
    const { rerender } = render(<CodeWindowPanel />)
    expect(shown()).toEqual(['GOAL', 'THROW IN', 'Ana', 'Free'])
    codeWindowState.selectedButtonIds = []
    rerender(<CodeWindowPanel />)
    expect(shown()).toEqual(['GOAL', 'THROW IN', 'Free'])
  })
})

describe('CodeWindowPanel saving', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    codeWindowState.isDirty = true
    codeWindowState.saveLayout.mockReset().mockRejectedValue(new Error('full'))
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    codeWindowState.isDirty = false
    codeWindowState.saveLayout.mockReset().mockResolvedValue(undefined)
  })

  it('says once that saving failed, however often it is tried', async () => {
    const codeWindow = () => (
      <>
        <CodeWindowPanel />
        <Toaster />
      </>
    )
    const { rerender } = render(codeWindow())
    await act(() => vi.advanceTimersByTimeAsync(1100))
    codeWindowState.layout = { ...codeWindowState.layout }
    rerender(codeWindow())
    await act(() => vi.advanceTimersByTimeAsync(1100))

    expect(codeWindowState.saveLayout).toHaveBeenCalledTimes(2)
    expect(screen.getAllByText('codeWindow.saveFailed')).toHaveLength(1)
    expect(screen.getByText('full')).toBeInTheDocument()
  })

  it('says that it is saving until that fails, and again after an edit', async () => {
    const { rerender } = render(<CodeWindowPanel />)
    expect(screen.getByText('codeWindow.saving')).toBeInTheDocument()

    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(screen.queryByText('codeWindow.saving')).not.toBeInTheDocument()

    codeWindowState.layout = { ...codeWindowState.layout }
    rerender(<CodeWindowPanel />)
    expect(screen.getByText('codeWindow.saving')).toBeInTheDocument()
  })
})

describe('CodeWindowPanel FIFA templates', () => {
  const fifa = (category: string) =>
    ({
      id: category,
      projectId: 'p1',
      category,
      label: category,
      subcategory: null,
      coderId: 'FIFA',
      qualifiers: [{ group: 'PRESS LOCATION', text: 'High' }],
    }) as any
  const mine = { version: '1.0', buttons: [] }

  beforeEach(() => {
    vi.clearAllMocks()
    projectState.currentProject = {
      id: 'p1',
      name: 'Test',
      projectDir: '/proj',
      videoPath: '/v.mp4',
    } as any
    codeWindowState.isEditMode = true
    codeWindowState.selectedButtonIds = []
    codeWindowState.layout = mine
    vi.mocked(commands.getProjectAnnotations).mockResolvedValue({
      status: 'ok',
      data: [fifa('XA_PRESS'), fifa('XA_THROW IN')],
    })
  })

  it('keeps the user’s layout aside and loads a FIFA template', async () => {
    const user = userEvent.setup()
    render(<CodeWindowPanel />)
    await user.click(screen.getByText('Template'))
    await user.click(await screen.findByText('codeWindow.fifa.phaseTemplate'))

    await waitFor(() => expect(codeWindowState.setLayout).toHaveBeenCalled())
    expect(commands.saveCodeWindowBackup).toHaveBeenCalledWith('/proj', mine)
    expect(codeWindowState.setLayout.mock.calls[0][0].version).toBe(
      'fifa-phase'
    )
    expect(codeWindowState.saveLayout).toHaveBeenCalledWith('/proj')
  })

  it('reports a template write failure immediately', async () => {
    codeWindowState.saveLayout.mockRejectedValueOnce(new Error('disk full'))
    const user = userEvent.setup()
    render(
      <>
        <CodeWindowPanel embedded />
        <Toaster />
      </>
    )
    await user.click(screen.getByText('Template'))
    await user.click(await screen.findByText('codeWindow.fifa.phaseTemplate'))
    expect(await screen.findByText('disk full')).toBeInTheDocument()
    expect(emitLayoutChanged).not.toHaveBeenCalled()
  })

  it('keeps the embedded template undo step by avoiding a self-reload', async () => {
    const user = userEvent.setup()
    render(<CodeWindowPanel embedded />)
    await user.click(screen.getByText('Template'))
    await user.click(await screen.findByText('codeWindow.fifa.phaseTemplate'))
    await waitFor(() => expect(codeWindowState.saveLayout).toHaveBeenCalled())
    expect(emitLayoutChanged).not.toHaveBeenCalled()
  })

  it('offers FIFA templates in a project without FIFA annotations', async () => {
    vi.mocked(commands.getProjectAnnotations).mockResolvedValue({
      status: 'ok',
      data: [],
    })
    const user = userEvent.setup()
    render(<CodeWindowPanel />)
    await user.click(screen.getByText('Template'))
    await user.click(await screen.findByText('codeWindow.fifa.phaseTemplate'))
    await waitFor(() => expect(codeWindowState.setLayout).toHaveBeenCalled())
    const phases = codeWindowState.setLayout.mock.calls[0][0]
    expect(phases.version).toBe('fifa-phase')
    expect(
      phases.buttons.filter((b: any) => b.buttonType === 'tag')
    ).toHaveLength(10)

    // Without FIFA annotations, the events and their qualifiers are FIFA's.
    await user.click(screen.getByText('Template'))
    await user.click(await screen.findByText('codeWindow.fifa.eventTemplate'))
    await waitFor(() =>
      expect(codeWindowState.setLayout).toHaveBeenCalledTimes(2)
    )
    const events = codeWindowState.setLayout.mock.calls[1][0]
    expect(events.version).toBe('fifa-event')
    expect(
      events.buttons
        .filter((b: any) => b.buttonType === 'tag')
        .map((b: any) => b.label)
    ).toEqual(FIFA_EVENT_TYPES)
    expect(
      events.buttons.filter((b: any) => b.buttonType === 'qualifier')
    ).toHaveLength(
      // Each event type has its own buttons; the player groups stay empty.
      Object.values(FIFA_QUALIFIERS.event)
        .flat()
        .reduce((sum, g) => sum + g.values.length, 0)
    )
  })

  it('fills the players template with the dataset’s players who appeared', async () => {
    vi.mocked(commands.getProjectAnnotations).mockResolvedValue({
      status: 'ok',
      data: [],
    })
    const player = (playerId: string, side: string, jersey: number) => ({
      playerId,
      teamId: side,
      side,
      name: `Player ${playerId}`,
      jersey,
    })
    vi.mocked(commands.loadActiveProviderAnalysisData).mockResolvedValueOnce({
      status: 'ok',
      data: {
        ...mockAnalysis,
        teams: [
          { teamId: 'home', side: 'Home', name: 'Home FC' },
          { teamId: 'away', side: 'Away', name: 'Away FC' },
        ],
        players: [
          player('h10', 'Home', 10),
          player('h7', 'Home', 7),
          // On the bench all match: no tracking samples.
          player('h20', 'Home', 20),
          player('a9', 'Away', 9),
        ],
        periodStarts: [],
        events: [],
      },
    })
    vi.mocked(commands.loadTrackedPlayers).mockResolvedValueOnce({
      status: 'ok',
      data: ['h10', 'h7', 'a9'].map(playerId => ({
        playerId,
        teamId: playerId[0] === 'h' ? 'home' : 'away',
        side: playerId[0] === 'h' ? 'home' : 'away',
      })),
    })
    const user = userEvent.setup()
    render(<CodeWindowPanel />)
    await user.click(screen.getByText('Template'))
    await user.click(await screen.findByText('codeWindow.fifa.playerTemplate'))
    await waitFor(() => expect(codeWindowState.setLayout).toHaveBeenCalled())
    const players = codeWindowState.setLayout.mock.calls[0][0].buttons
      .filter((b: any) => b.buttonType === 'tag')
      .map((b: any) => [b.category, b.subcategory])
    expect(players).toEqual([
      ['Home FC', '7 Player h7'],
      ['Home FC', '10 Player h10'],
      ['Away FC', '9 Player a9'],
    ])
  })

  it('restores the kept layout, and switching templates keeps it', async () => {
    codeWindowState.layout = { version: 'fifa-event', buttons: [] }
    vi.mocked(commands.loadCodeWindowBackup).mockResolvedValue({
      status: 'ok',
      data: mine,
    })
    const user = userEvent.setup()
    render(<CodeWindowPanel />)
    await user.click(screen.getByText('Template'))
    await user.click(await screen.findByText('codeWindow.fifa.playerTemplate'))
    await waitFor(() => expect(codeWindowState.setLayout).toHaveBeenCalled())
    // Already a FIFA template: the kept layout is not overwritten.
    expect(commands.saveCodeWindowBackup).not.toHaveBeenCalled()

    await user.click(screen.getByText('Template'))
    await user.click(await screen.findByText('codeWindow.fifa.restore'))
    await waitFor(() =>
      expect(codeWindowState.setLayout).toHaveBeenLastCalledWith(mine)
    )
  })
})
