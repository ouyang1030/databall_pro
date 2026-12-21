import { describe, it, expect, beforeEach, vi } from 'vitest'
import { useAnnotationStore } from './annotationStore'
import { commands } from '@/lib/bindings'
import { useProjectStore } from './projectStore'
import { usePlaybackStore } from './playbackStore'
import type { Project } from '@/lib/bindings'
import type {
  Annotation,
  UpdateAnnotation,
  CreateAnnotation,
  FifaTimelineImport,
  FifaTimelineOptions,
} from '@/lib/bindings'

vi.mock('@/lib/bindings', () => ({
  commands: {
    getProjectAnnotations: vi.fn(),
    createAnnotation: vi.fn(),
    updateAnnotation: vi.fn(),
    deleteAnnotation: vi.fn(),
    restoreAnnotation: vi.fn(),
    autoClipAnnotation: vi.fn(),
    updateAnnotationClipPath: vi.fn(),
    importFifaTimeline: vi.fn(),
    replaceAnnotations: vi.fn(),
  },
}))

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
    usePlaybackStore.getState().reset()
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

  it('adds an open annotation without touching its neighbours', async () => {
    const before = { id: 'before', startFrame: 10, endFrame: null }
    const after = { id: 'after', startFrame: 90, endFrame: 120 }
    useAnnotationStore.setState({ annotations: [before, after] as any })
    const input = { id: 'new', startFrame: 50, endFrame: null } as any
    vi.mocked(commands.createAnnotation).mockResolvedValue({
      status: 'ok',
      data: input,
    })

    await useAnnotationStore.getState().addAnnotation('/path', input)

    expect(commands.createAnnotation).toHaveBeenCalledWith('/path', input)
    expect(commands.updateAnnotation).not.toHaveBeenCalled()
    expect(useAnnotationStore.getState().annotations).toEqual([
      before,
      after,
      input,
    ])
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

  it('undoes an update by restoring the exact nullable snapshot', async () => {
    const initial = {
      id: '1',
      projectId: 'p',
      category: 'Attack',
      subcategory: null,
      label: 'Open',
      startFrame: 10,
      endFrame: null,
      coderId: 'coder',
      schemeVersion: 'v1',
      notes: null,
      qualifiers: [{ group: 'Outcome', text: 'Won' }],
      clipPath: '/clips/original.mp4',
      createdAt: 'created',
      updatedAt: 'before',
    } as Annotation
    const updated = {
      ...initial,
      endFrame: 30,
      notes: 'closed',
      updatedAt: 'after',
    }
    useAnnotationStore.setState({ annotations: [initial] })
    vi.mocked(commands.updateAnnotation).mockResolvedValue({
      status: 'ok',
      data: updated,
    })
    vi.mocked(commands.restoreAnnotation).mockResolvedValue({
      status: 'ok',
      data: initial,
    })

    await useAnnotationStore.getState().updateAnnotation('/path', {
      id: '1',
      projectId: 'p',
      startFrame: null,
      endFrame: 30,
      label: null,
      notes: 'closed',
    })
    await useUndoStore.getState().undo()

    expect(commands.restoreAnnotation).toHaveBeenCalledWith('/path', initial)
    expect(useAnnotationStore.getState().annotations).toEqual([initial])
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

  it('undoes a delete with the full clip-bearing snapshot', async () => {
    const initial = {
      id: '1',
      projectId: 'p',
      label: 'Delete Me',
      endFrame: null,
      notes: null,
      clipPath: '/clips/keep.mp4',
      createdAt: 'created',
      updatedAt: 'updated',
    } as Annotation
    useAnnotationStore.setState({ annotations: [initial] })
    vi.mocked(commands.deleteAnnotation).mockResolvedValue({
      status: 'ok',
      data: null,
    })
    vi.mocked(commands.restoreAnnotation).mockResolvedValue({
      status: 'ok',
      data: initial,
    })

    await useAnnotationStore.getState().deleteAnnotation('/path', '1')
    await useUndoStore.getState().undo()

    expect(commands.restoreAnnotation).toHaveBeenCalledWith('/path', initial)
    expect(useAnnotationStore.getState().annotations).toEqual([initial])
  })

  describe('FIFA timeline import', () => {
    const options: FifaTimelineOptions = {
      kinds: ['phase', 'player'],
      teams: [{ code: 'A', side: 'home' }],
      videoFps: 25,
      videoDurationS: 5400,
    }
    const annotation = (id: string, coderId: string) =>
      ({ id, projectId: 'p', coderId, qualifiers: [] }) as unknown as Annotation
    const imported = (
      created: Annotation[],
      replaced: Annotation[]
    ): FifaTimelineImport => ({
      created,
      replaced,
      matchedLabels: 99,
      playerLabels: 100,
      matchedPlayers: 2,
      playerRows: 2,
      outsideVideo: 0,
      replacedSeparators: 0,
      frameIndex: true,
    })
    const ids = () => useAnnotationStore.getState().annotations.map(a => a.id)

    it('replaces the earlier import and undoes and redoes it as one step', async () => {
      const mine = annotation('mine', 'user')
      const earlier = annotation('earlier', 'FIFA')
      const created = [annotation('new-1', 'FIFA'), annotation('new-2', 'FIFA')]
      useAnnotationStore.setState({
        annotations: [mine, earlier],
        selectedAnnotationId: 'earlier',
      })
      vi.mocked(commands.importFifaTimeline).mockResolvedValue({
        status: 'ok',
        data: imported(created, [earlier]),
      })
      vi.mocked(commands.replaceAnnotations).mockResolvedValue({
        status: 'ok',
        data: null,
      })

      await useAnnotationStore
        .getState()
        .importFifaTimeline('/path', '/timeline.json', options)

      expect(commands.importFifaTimeline).toHaveBeenCalledWith(
        '/path',
        '/timeline.json',
        options
      )
      expect(ids()).toEqual(['mine', 'new-1', 'new-2'])
      expect(useAnnotationStore.getState().selectedAnnotationId).toBeNull()

      await useUndoStore.getState().undo()
      expect(commands.replaceAnnotations).toHaveBeenLastCalledWith(
        '/path',
        'p',
        ['new-1', 'new-2'],
        [earlier]
      )
      expect(ids()).toEqual(['mine', 'earlier'])

      await useUndoStore.getState().redo()
      expect(commands.replaceAnnotations).toHaveBeenLastCalledWith(
        '/path',
        'p',
        ['earlier'],
        created
      )
      expect(ids()).toEqual(['mine', 'new-1', 'new-2'])
    })

    it('throws the reason a timeline cannot be placed and changes nothing', async () => {
      const mine = annotation('mine', 'user')
      useAnnotationStore.setState({ annotations: [mine] })
      vi.mocked(commands.importFifaTimeline).mockResolvedValue({
        status: 'error',
        error: { type: 'Validation', message: 'Only 52 % of the labels match' },
      } as never)

      await expect(
        useAnnotationStore
          .getState()
          .importFifaTimeline('/path', '/timeline.json', options)
      ).rejects.toThrow('Only 52 %')
      expect(ids()).toEqual(['mine'])
      expect(useUndoStore.getState().canUndo).toBe(false)
    })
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

  it('cuts VFR annotations at exact presentation timestamps', async () => {
    const annotation = {
      id: 'vfr',
      clipPath: null,
    } as Annotation
    useAnnotationStore.setState({ annotations: [annotation] })
    usePlaybackStore.getState().setFrameIndex({
      fps: 25,
      count: 4,
      ptsMs: [0, 40, 100, 180],
    })
    vi.mocked(commands.autoClipAnnotation).mockResolvedValue({
      status: 'ok',
      data: '/project/clips/vfr.mp4',
    })
    vi.mocked(commands.updateAnnotationClipPath).mockResolvedValue({
      status: 'ok',
      data: null,
    })

    await useAnnotationStore
      .getState()
      .generateClipForAnnotation(
        '/project',
        '/project/video.mp4',
        'vfr',
        'Attack',
        1,
        3
      )

    expect(commands.autoClipAnnotation).toHaveBeenCalledWith(
      '/project',
      '/project/video.mp4',
      'vfr',
      'Attack',
      0.04,
      0.18
    )
    expect(useAnnotationStore.getState().annotations[0]?.clipPath).toBe(
      '/project/clips/vfr.mp4'
    )
  })
  it('does not show a clip the database did not record', async () => {
    useAnnotationStore.setState({
      annotations: [{ id: 'a', clipPath: null } as Annotation],
    })
    vi.mocked(commands.autoClipAnnotation).mockResolvedValue({
      status: 'ok',
      data: '/project/clips/a.mp4',
    })
    vi.mocked(commands.updateAnnotationClipPath).mockResolvedValue({
      status: 'error',
      error: { type: 'Database', message: 'database is locked' },
    })

    await expect(
      useAnnotationStore
        .getState()
        .generateClipForAnnotation(
          '/project',
          '/project/video.mp4',
          'a',
          'Attack',
          1,
          3
        )
    ).rejects.toThrow('database is locked')
    // Shown now, it would be gone the next time the project is opened.
    expect(useAnnotationStore.getState().annotations[0]?.clipPath).toBeNull()
  })

  it('returns failure rather than a retained selection when creation fails', async () => {
    useAnnotationStore.setState({
      annotations: [{ id: 'old' } as Annotation],
      selectedAnnotationId: 'old',
    })
    vi.mocked(commands.createAnnotation).mockResolvedValueOnce({
      status: 'error',
      error: { type: 'Validation', message: 'Cannot create' },
    })
    const created = await useAnnotationStore
      .getState()
      .addAnnotation('/path', {} as CreateAnnotation)
    expect(created).toBeNull()
    expect(useAnnotationStore.getState().selectedAnnotationId).toBe('old')
    expect(useUndoStore.getState().past).toEqual([])
  })

  it('keeps failed annotation Undo in past for retry', async () => {
    vi.mocked(commands.createAnnotation).mockResolvedValueOnce({
      status: 'ok',
      data: { id: 'new' } as Annotation,
    })
    await useAnnotationStore
      .getState()
      .addAnnotation('/path', {} as CreateAnnotation)
    const past = useUndoStore.getState().past
    vi.mocked(commands.deleteAnnotation).mockResolvedValueOnce({
      status: 'error',
      error: { type: 'Validation', message: 'Cannot delete' },
    })
    await useUndoStore.getState().undo()
    expect(useUndoStore.getState().past).toEqual(past)
    expect(useUndoStore.getState().future).toEqual([])
    expect(useAnnotationStore.getState().annotations[0]?.id).toBe('new')
  })
  it('ignores a late read after switching to a project with the same ID', async () => {
    useProjectStore
      .getState()
      .setCurrentProject({ id: 'p', projectDir: '/first' } as Project)
    let finish!: () => void
    vi.mocked(commands.getProjectAnnotations).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = () =>
            resolve({ status: 'ok', data: [{ id: 'old' } as Annotation] })
        })
    )
    const loading = useAnnotationStore.getState().loadAnnotations('/first', 'p')
    useProjectStore
      .getState()
      .setCurrentProject({ id: 'p', projectDir: '/second' } as Project)
    useAnnotationStore.setState({ annotations: [{ id: 'new' } as Annotation] })
    finish()
    await loading
    expect(useAnnotationStore.getState().annotations[0]?.id).toBe('new')
  })

  it('retries an annotation read when a mutation completed during its query', async () => {
    let finish!: () => void
    const added = { id: 'added', label: 'Added' } as Annotation
    vi.mocked(commands.getProjectAnnotations)
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finish = () => resolve({ status: 'ok', data: [] })
          })
      )
      .mockResolvedValueOnce({ status: 'ok', data: [added] })
    vi.mocked(commands.createAnnotation).mockResolvedValue({
      status: 'ok',
      data: added,
    })
    const loading = useAnnotationStore
      .getState()
      .loadAnnotations('/project', 'p')
    await useAnnotationStore
      .getState()
      .addAnnotation('/project', { endFrame: 100 } as CreateAnnotation)
    finish()
    await loading
    expect(useAnnotationStore.getState().annotations).toEqual([added])
    expect(commands.getProjectAnnotations).toHaveBeenCalledTimes(2)
  })

  it('discards a late recording create result after changing projects', async () => {
    useProjectStore
      .getState()
      .setCurrentProject({ id: 'p', projectDir: '/first' } as Project)
    let finish!: () => void
    vi.mocked(commands.createAnnotation).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = () =>
            resolve({ status: 'ok', data: { id: 'old' } as Annotation })
        })
    )
    const creating = useAnnotationStore
      .getState()
      .addAnnotation('/first', {} as CreateAnnotation)
    useProjectStore
      .getState()
      .setCurrentProject({ id: 'p', projectDir: '/second' } as Project)
    useAnnotationStore.setState({ annotations: [] })
    useUndoStore.getState().clear()
    finish()
    await creating
    expect(useAnnotationStore.getState().annotations).toEqual([])
    expect(useUndoStore.getState().past).toHaveLength(0)
  })
})
