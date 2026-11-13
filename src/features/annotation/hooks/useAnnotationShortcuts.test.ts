import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useAnnotationShortcuts } from './useAnnotationShortcuts'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useUIStore } from '@/shared/stores/uiStore'
import type { Annotation } from '@/lib/bindings'
import { toast } from 'sonner'
import { triggerCodeButton } from '@/features/codewindow/utils/triggerCodeButton'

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
  // The store as the backend leaves it: a created row keeps the id it was
  // given, a closed row gets its end frame.
  const persist = () => {
    const add = vi.fn(async (_path: string, input: any) => {
      const created = { ...input } as Annotation
      useAnnotationStore.setState(state => ({
        annotations: [...state.annotations, created],
      }))
      return created
    })
    const update = vi.fn(async (_path: string, input: any) => {
      const closed = {
        ...useAnnotationStore
          .getState()
          .annotations.find(a => a.id === input.id),
        endFrame: input.endFrame,
      } as Annotation
      useAnnotationStore.setState(state => ({
        annotations: state.annotations.map(a =>
          a.id === closed.id ? closed : a
        ),
      }))
      return closed
    })
    useAnnotationStore.setState({
      addAnnotation: add as any,
      updateAnnotation: update as any,
    })
    return { add, update }
  }
  const press = (key: string) =>
    act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key }))
    })
  const buttonQ = () => useCodeWindowStore.getState().shortcuts.q!.id

  beforeEach(() => {
    vi.resetAllMocks()

    const btnQ = makeButton('Form 1', 'q', 'Phase A', 'Sub A')
    const btnW = makeButton('Form 2', 'w', 'Phase B', 'Sub B')

    useCodeWindowStore.setState({
      isEditMode: false,
      pendingButtonId: null,
      pendingAnnotationId: null,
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
    const { add, update } = persist()
    renderHook(() => useAnnotationShortcuts())
    await press('q')
    add.mockResolvedValueOnce(null as any)
    await press('w')
    await press('q')
    expect(add).toHaveBeenCalledTimes(3)
    expect(update).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledTimes(1)
  })

  describe('one recording shared with button clicks', () => {
    it('ends with its key a recording started by clicking the button', async () => {
      const { add, update } = persist()
      renderHook(() => useAnnotationShortcuts())

      await act(() => triggerCodeButton(buttonQ()))
      usePlaybackStore.setState({ currentFrame: 450 })
      await press('q')

      expect(add).toHaveBeenCalledTimes(1)
      expect(update).toHaveBeenCalledTimes(1)
      expect(useAnnotationStore.getState().annotations).toEqual([
        expect.objectContaining({ startFrame: 300, endFrame: 450 }),
      ])
      expect(useCodeWindowStore.getState().pendingButtonId).toBeNull()
    })

    it('ends with a click a recording started by its key', async () => {
      const { add, update } = persist()
      renderHook(() => useAnnotationShortcuts())

      await press('q')
      // The button shows the recording the key started.
      expect(useCodeWindowStore.getState().pendingButtonId).toBe(buttonQ())
      usePlaybackStore.setState({ currentFrame: 450 })
      await act(() => triggerCodeButton(buttonQ()))

      expect(add).toHaveBeenCalledTimes(1)
      expect(update).toHaveBeenCalledTimes(1)
      expect(useAnnotationStore.getState().annotations).toEqual([
        expect.objectContaining({ startFrame: 300, endFrame: 450 }),
      ])
    })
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

  it('triggers annotation creation on shortcut key press', async () => {
    const { add } = persist()
    renderHook(() => useAnnotationShortcuts())

    await press('q')

    expect(add).toHaveBeenCalledWith(
      '/dir',
      expect.objectContaining({
        projectId: 'p1',
        startFrame: 300,
        endFrame: null,
        label: 'Form 1',
        category: 'Phase A',
        subcategory: 'Sub A',
      }),
      false,
      true
    )
    expect(toast.success).toHaveBeenCalledWith('Annotation Added', {
      description: 'Form 1 at frame 300',
    })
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
      const { add, update } = persist()
      renderHook(() => useAnnotationShortcuts())

      await press('q')
      usePlaybackStore.setState({ currentFrame: 450 })
      await press('q')

      expect(add).toHaveBeenCalledTimes(1)
      // Ending is its own history step: undo reopens the annotation.
      expect(update).toHaveBeenCalledWith(
        '/dir',
        expect.objectContaining({ startFrame: null, endFrame: 450 }),
        false
      )
      expect(toast.success).toHaveBeenLastCalledWith('Annotation Closed', {
        description: 'Form 1 ended at frame 450',
      })
    })

    it('closes previous annotation when different key is pressed', async () => {
      const { add, update } = persist()
      renderHook(() => useAnnotationShortcuts())

      await press('q')
      const started = useAnnotationStore.getState().annotations[0]!
      await press('w')

      expect(add).toHaveBeenCalledTimes(2)
      expect(update).toHaveBeenCalledWith(
        '/dir',
        expect.objectContaining({ id: started.id, endFrame: 300 }),
        true
      )
    })
  })
})
