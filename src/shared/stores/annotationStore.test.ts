import { describe, it, expect, beforeEach, vi } from 'vitest'
import { useAnnotationStore } from './annotationStore'
import { commands } from '@/lib/bindings'
import type {
  Annotation,
  UpdateAnnotation,
  CreateAnnotation,
} from '@/lib/bindings'

// Mock the bindings
vi.mock('@/lib/bindings', () => ({
  commands: {
    getProjectAnnotations: vi.fn(),
    createAnnotation: vi.fn(),
    updateAnnotation: vi.fn(),
    deleteAnnotation: vi.fn(),
  },
}))

// Mock undoStore to avoid side effects or just rely on real one?
// Let's spy on it.
import { useUndoStore } from './undoStore'

describe('annotationStore', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    useAnnotationStore.setState({
      annotations: [],
      selectedAnnotationId: null,
      isLoading: false,
      error: null,
    })
    useUndoStore.getState().clear()
  })

  it('initializes with default state', () => {
    const state = useAnnotationStore.getState()
    expect(state.annotations).toEqual([])
    expect(state.selectedAnnotationId).toBeNull()
    expect(state.isLoading).toBe(false)
    expect(state.error).toBeNull()
  })

  it('selects an annotation', () => {
    useAnnotationStore.getState().selectAnnotation('123')
    expect(useAnnotationStore.getState().selectedAnnotationId).toBe('123')

    useAnnotationStore.getState().selectAnnotation(null)
    expect(useAnnotationStore.getState().selectedAnnotationId).toBeNull()
  })

  it('adds an annotation and selects it (pushes undo)', async () => {
    const newAnnotation = { id: 'new-1', label: 'Test' }
    vi.mocked(commands.createAnnotation).mockResolvedValue({
      status: 'ok',
      data: newAnnotation as any,
    })
    const pushSpy = vi.spyOn(useUndoStore.getState(), 'pushCommand')

    await useAnnotationStore
      .getState()
      .addAnnotation('/path', {} as unknown as CreateAnnotation)

    expect(useAnnotationStore.getState().annotations).toContainEqual(
      newAnnotation
    )
    expect(useAnnotationStore.getState().selectedAnnotationId).toBe('new-1')
    expect(pushSpy).toHaveBeenCalled()
  })

  it('updates an annotation (pushes undo)', async () => {
    const initial = { id: '1', label: 'Old' }
    useAnnotationStore.setState({ annotations: [initial as any] })

    const updated = { id: '1', label: 'New' }
    vi.mocked(commands.updateAnnotation).mockResolvedValue({
      status: 'ok',
      data: updated as unknown as Annotation,
    })
    const pushSpy = vi.spyOn(useUndoStore.getState(), 'pushCommand')

    await useAnnotationStore
      .getState()
      .updateAnnotation('/path', { id: '1' } as unknown as UpdateAnnotation)

    expect(useAnnotationStore.getState().annotations[0]).toEqual(updated)
    expect(pushSpy).toHaveBeenCalled()
  })

  it('deletes an annotation (pushes undo)', async () => {
    const initial = { id: '1', label: 'Delete Me' }
    useAnnotationStore.setState({
      annotations: [initial as any],
      selectedAnnotationId: '1',
    })
    vi.mocked(commands.deleteAnnotation).mockResolvedValue({
      status: 'ok',
      data: null,
    })
    const pushSpy = vi.spyOn(useUndoStore.getState(), 'pushCommand')

    await useAnnotationStore.getState().deleteAnnotation('/path', '1')

    expect(useAnnotationStore.getState().annotations).toHaveLength(0)
    expect(useAnnotationStore.getState().selectedAnnotationId).toBeNull()
    expect(pushSpy).toHaveBeenCalled()
  })

  it('handles update errors', async () => {
    useAnnotationStore.setState({
      annotations: [{ id: '1', label: 'Old' } as any],
    })
    vi.mocked(commands.updateAnnotation).mockResolvedValue({
      status: 'error',
      error: { message: 'Fail' } as any,
    })

    await useAnnotationStore
      .getState()
      .updateAnnotation('/path', { id: '1' } as any)

    expect(useAnnotationStore.getState().error).toBe('Fail')
    // Should verify state didn't change (optimistic update logic might change this exp later)
    expect(useAnnotationStore.getState().annotations[0]!.label).toBe('Old')
  })
})
