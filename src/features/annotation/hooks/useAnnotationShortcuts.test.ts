import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useAnnotationShortcuts } from './useAnnotationShortcuts'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useUIStore } from '@/shared/stores/uiStore'
import type { Annotation } from '@/lib/bindings'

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
      isEditMode: false,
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

  it('starts a fresh recording on the first key after switching same-ID projects', async () => {
    let count = 0
    vi.mocked(useAnnotationStore.getState().addAnnotation).mockImplementation(
      async (_path, input) => {
        const id = `recording-${++count}`
        const created = { ...input, id } as Annotation
        useAnnotationStore.setState({
          selectedAnnotationId: id,
          annotations: [created],
        })
        return created
      }
    )
    renderHook(() => useAnnotationShortcuts())
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
    })
    useProjectStore
      .getState()
      .setCurrentProject({ id: 'p1', projectDir: '/other' } as any)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
    })
    expect(useAnnotationStore.getState().addAnnotation).toHaveBeenCalledTimes(2)
    expect(
      useAnnotationStore.getState().updateAnnotation
    ).not.toHaveBeenCalled()
  })
  it('starts fresh after closing succeeds but creating the next recording fails', async () => {
    const original = { id: 'old', label: 'Old', endFrame: null } as Annotation
    const next = { id: 'next', label: 'Next', endFrame: null } as Annotation
    const add = vi.mocked(useAnnotationStore.getState().addAnnotation)
    add
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(next)
    vi.mocked(
      useAnnotationStore.getState().updateAnnotation
    ).mockResolvedValueOnce({ ...original, endFrame: 300 })
    renderHook(() => useAnnotationShortcuts())
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
    })
    useAnnotationStore.setState({ annotations: [original] })
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w' }))
    })
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
    })
    expect(add).toHaveBeenCalledTimes(3)
    expect(
      useAnnotationStore.getState().updateAnnotation
    ).toHaveBeenCalledTimes(1)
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

  it('suppresses tagging after entering edit mode and resumes in use mode', async () => {
    renderHook(() => useAnnotationShortcuts())
    const addSpy = useAnnotationStore.getState().addAnnotation
    const updateSpy = useAnnotationStore.getState().updateAnnotation

    await act(async () => {
      useCodeWindowStore.getState().setEditMode(true)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
    })

    expect(addSpy).not.toHaveBeenCalled()
    expect(updateSpy).not.toHaveBeenCalled()

    await act(async () => {
      useCodeWindowStore.getState().setEditMode(false)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
    })

    expect(addSpy).toHaveBeenCalledTimes(1)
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
        addAnnotation: vi.fn().mockResolvedValue(mockAnnotation),
        updateAnnotation: vi.fn().mockResolvedValue(mockAnnotation),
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
        addAnnotation: vi.fn().mockResolvedValue(mockAnnotation),
        updateAnnotation: vi.fn().mockResolvedValue(mockAnnotation),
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
      expect(
        useAnnotationStore.getState().updateAnnotation
      ).toHaveBeenCalledWith(
        '/dir',
        expect.objectContaining({ id: 'ann-1', endFrame: 300 }),
        true
      )
    })
  })
})
