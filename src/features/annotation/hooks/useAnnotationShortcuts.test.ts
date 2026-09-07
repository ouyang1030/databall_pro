import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useAnnotationShortcuts } from './useAnnotationShortcuts'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useUIStore } from '@/shared/stores/uiStore'

// Mock toast
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

const makeButton = (
  label: string,
  shortcut: string,
  category: string,
  subcategory: string
) => ({
  id: crypto.randomUUID(),
  label,
  shortcut,
  color: '#fff',
  category,
  subcategory,
  x: 0,
  y: 0,
  width: 18,
  height: 8,
  parentId: null,
  zIndex: 0,
})

describe('useAnnotationShortcuts', () => {
  beforeEach(() => {
    vi.resetAllMocks()

    const btnQ = makeButton('Form 1', 'q', 'Phase A', 'Sub A')
    const btnW = makeButton('Form 2', 'w', 'Phase B', 'Sub B')

    useCodeWindowStore.setState({
      layout: { version: '1.0', buttons: [btnQ, btnW] },
      shortcuts: {
        q: btnQ as any,
        w: btnW as any,
      },
    })

    useProjectStore.setState({
      currentProject: { id: 'p1', projectDir: '/dir' } as any,
    })

    usePlaybackStore.setState({
      currentFrame: 300,
    })

    useAnnotationStore.setState({
      annotations: [],
      addAnnotation: vi.fn(),
      updateAnnotation: vi.fn(),
    })

    useUIStore.setState({ commandPaletteOpen: false })
  })

  it('ignores shortcut keys pressed with a modifier (e.g. ⌘K)', () => {
    // A code-window button bound to "k" must not fire an annotation when the
    // user presses ⌘K to open the command palette.
    const btnK = makeButton('KeyK', 'k', 'Phase C', 'Sub C')
    useCodeWindowStore.setState(state => ({
      layout: {
        version: '1.0',
        buttons: [...(state.layout?.buttons ?? []), btnK],
      },
      shortcuts: { ...state.shortcuts, k: btnK as any },
    }))

    renderHook(() => useAnnotationShortcuts())
    const addSpy = useAnnotationStore.getState().addAnnotation

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'k', metaKey: true })
    )
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'q', ctrlKey: true })
    )

    expect(addSpy).not.toHaveBeenCalled()
  })

  it('suppresses shortcuts while the command palette is open', () => {
    useUIStore.setState({ commandPaletteOpen: true })
    renderHook(() => useAnnotationShortcuts())
    const addSpy = useAnnotationStore.getState().addAnnotation

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))

    expect(addSpy).not.toHaveBeenCalled()
  })

  it('triggers annotation creation on shortcut key press', () => {
    renderHook(() => useAnnotationShortcuts())

    const addSpy = useAnnotationStore.getState().addAnnotation

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))

    expect(addSpy).toHaveBeenCalledWith(
      '/dir',
      expect.objectContaining({
        projectId: 'p1',
        startFrame: 300,
        label: 'Form 1',
        category: 'Phase A',
        subcategory: 'Sub A',
        schemeVersion: '1.0',
      }),
      false,
      true
    )
  })

  it('ignores unregistered keys', () => {
    renderHook(() => useAnnotationShortcuts())
    const addSpy = useAnnotationStore.getState().addAnnotation

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z' }))

    expect(addSpy).not.toHaveBeenCalled()
  })

  it('ignores input fields', () => {
    renderHook(() => useAnnotationShortcuts())

    const input = document.createElement('input')
    const event = new KeyboardEvent('keydown', { key: 'q' })
    Object.defineProperty(event, 'target', { value: input })

    window.dispatchEvent(event)
  })

  describe('Toggle Mark End', () => {
    it('closes annotation when same key is pressed twice', async () => {
      const mockAnnotation = {
        id: 'ann-1',
        projectId: 'p1',
        label: 'Form 1',
        category: 'Phase A',
        subcategory: 'Sub A',
        startFrame: 100,
        endFrame: null,
        coderId: 'user',
        schemeVersion: '1.0',
        notes: null,
        tags: [],
        clipPath: null,
        createdAt: '',
        updatedAt: '',
      }

      useAnnotationStore.setState({
        annotations: [mockAnnotation],
        addAnnotation: vi.fn().mockResolvedValue(undefined),
        updateAnnotation: vi.fn().mockResolvedValue(undefined),
      })

      renderHook(() => useAnnotationShortcuts())

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
      })

      const addSpy = useAnnotationStore.getState().addAnnotation
      expect(addSpy).toHaveBeenCalled()
    })

    it('closes previous annotation when different key is pressed', async () => {
      const mockAnnotation = {
        id: 'ann-1',
        projectId: 'p1',
        label: 'Form 1',
        category: 'Phase A',
        subcategory: 'Sub A',
        startFrame: 100,
        endFrame: null,
        coderId: 'user',
        schemeVersion: '1.0',
        notes: null,
        tags: [],
        clipPath: null,
        createdAt: '',
        updatedAt: '',
      }

      useAnnotationStore.setState({
        annotations: [mockAnnotation],
        addAnnotation: vi.fn().mockResolvedValue(undefined),
        updateAnnotation: vi.fn().mockResolvedValue(undefined),
      })

      renderHook(() => useAnnotationShortcuts())

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
      })

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w' }))
      })

      const addSpy = useAnnotationStore.getState().addAnnotation
      expect(addSpy).toHaveBeenCalledTimes(2)
    })
  })
})
