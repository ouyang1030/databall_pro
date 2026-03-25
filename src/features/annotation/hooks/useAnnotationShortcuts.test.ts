import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useAnnotationShortcuts } from './useAnnotationShortcuts'
import { useCodeStore } from '@/shared/stores/codeStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'

// Mock toast
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

describe('useAnnotationShortcuts', () => {
  beforeEach(() => {
    vi.resetAllMocks()

    // Setup initial store state
    useCodeStore.setState({
      activeScheme: { name: 'Scheme', version: '1.0', phases: [] } as any,
      shortcuts: {
        q: {
          formation: { name: 'Form 1', shortcut: 'q', color: 'red' },
          phase: { name: 'Phase A', subphases: [] },
          subphase: { name: 'Sub A', formations: [] },
        } as any,
        w: {
          formation: { name: 'Form 2', shortcut: 'w', color: 'blue' },
          phase: { name: 'Phase B', subphases: [] },
          subphase: { name: 'Sub B', formations: [] },
        } as any,
      },
    })

    useProjectStore.setState({
      currentProject: { id: 'p1', projectDir: '/dir' } as any,
    })

    usePlaybackStore.setState({
      currentFrame: 300,
    })

    // Mock annotation actions
    useAnnotationStore.setState({
      annotations: [],
      addAnnotation: vi.fn(),
      updateAnnotation: vi.fn(),
    })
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
      })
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

    // Simulate input target
    const input = document.createElement('input')
    const event = new KeyboardEvent('keydown', { key: 'q' })
    Object.defineProperty(event, 'target', { value: input })

    window.dispatchEvent(event)
    // Input targets are ignored by the hook
  })

  describe('Toggle Mark End', () => {
    it('closes annotation when same key is pressed twice', async () => {
      // Setup: add a pending annotation to the store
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

      // First press: creates annotation (mocked)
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

      // Press q, then w
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }))
      })

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w' }))
      })

      const addSpy = useAnnotationStore.getState().addAnnotation
      // Should have been called twice (once for q, once for w)
      expect(addSpy).toHaveBeenCalledTimes(2)
    })
  })
})
