import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const {
  mockEmitTogglePlayback,
  mockEmitStepFrame,
  codeWindowState,
  projectState,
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
    deleteSelectedButtons: vi.fn(),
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
    codeWindowState,
    projectState,
  }
})

vi.mock('@/lib/cross-window-sync', () => ({
  onPlaybackSync: vi.fn().mockResolvedValue(vi.fn()),
  emitAnnotationChanged: vi.fn(),
  emitLayoutChanged: vi.fn(),
  emitTogglePlayback: (...args: any[]) => mockEmitTogglePlayback(...args),
  emitStepFrame: (...args: any[]) => mockEmitStepFrame(...args),
}))

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), error: vi.fn() },
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, opts?: any) => opts?.defaultValue ?? k,
  }),
}))

vi.mock('./CodeButton', () => ({
  CodeButton: () => <div data-testid="code-button" />,
}))
vi.mock('./ButtonPropertiesPanel', () => ({
  ButtonPropertiesPanel: () => <div data-testid="properties-panel" />,
}))

vi.mock('@/shared/stores/codeWindowStore', () => {
  const fn: any = (selector: any) => selector(codeWindowState)
  fn.getState = () => codeWindowState
  return { useCodeWindowStore: fn }
})

vi.mock('@/shared/stores/projectStore', () => ({
  useProjectStore: (selector: any) => selector(projectState),
}))

vi.mock('@/shared/stores/annotationStore', () => ({
  useAnnotationStore: {
    getState: () => ({
      addAnnotation: vi.fn(),
      updateAnnotation: vi.fn(),
    }),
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

describe('CodeWindowPanel keyboard controls', () => {
  beforeEach(() => {
    vi.clearAllMocks()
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
})
