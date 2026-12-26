import { beforeEach, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { mockProject, mockAnnotation } from '@/test/mocks'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useUndoStore } from '@/shared/stores/undoStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useLiveStore } from '@/shared/stores/liveStore'
import { useExportSelection } from '@/features/export/hooks/useExportSelection'
import { triggerCodeButton } from './triggerCodeButton'

const commands = vi.hoisted(() => ({
  createAnnotation: vi.fn(),
  updateAnnotation: vi.fn(),
  restoreAnnotation: vi.fn(),
  deleteAnnotation: vi.fn(),
}))
vi.mock('@/lib/bindings', () => ({ commands }))

beforeEach(() => {
  vi.clearAllMocks()
  useProjectStore.getState().setCurrentProject(mockProject)
  useUndoStore.getState().clear()
  useLiveStore.getState().reset()
  useAnnotationStore.getState().clearAnnotations()
  useCodeWindowStore.getState().reset()
  useCodeWindowStore.setState({
    layout: {
      version: 'v1',
      buttons: ['pass', 'shot'].map(id => ({
        id,
        label: id,
        category: 'Action',
      })),
    } as never,
    isEditMode: false,
  })
  usePlaybackStore.getState().reset()
  usePlaybackStore.setState({ currentFrame: 100 })
  commands.createAnnotation.mockImplementation(async (_path, input) => ({
    status: 'ok',
    data: { ...mockAnnotation, ...input, qualifiers: [] },
  }))
  commands.updateAnnotation.mockImplementation(async (_path, input) => ({
    status: 'ok',
    data: {
      ...useAnnotationStore.getState().annotations.find(a => a.id === input.id),
      endFrame: input.endFrame,
    },
  }))
  commands.restoreAnnotation.mockImplementation(async (_path, data) => ({
    status: 'ok',
    data,
  }))
  commands.deleteAnnotation.mockResolvedValue({ status: 'ok', data: null })
})

it('restores the open recording on undo and excludes it from export until closed again', async () => {
  await triggerCodeButton('pass')
  const id = useCodeWindowStore.getState().pendingAnnotationId
  usePlaybackStore.setState({ currentFrame: 200 })
  await triggerCodeButton('pass')
  const { undo, redo } = useUndoStore.getState()
  await undo()
  expect(useCodeWindowStore.getState()).toMatchObject({
    pendingAnnotationId: id,
    pendingButtonId: 'pass',
  })
  const { result, unmount } = renderHook(() =>
    useExportSelection(mockProject.id)
  )
  expect(result.current.counts.all).toBe(0)
  unmount()
  await redo()
  expect(useCodeWindowStore.getState().pendingAnnotationId).toBeNull()
  expect(useAnnotationStore.getState().annotations[0]?.endFrame).toBe(200)
  await undo()
  usePlaybackStore.setState({ currentFrame: 250 })
  await triggerCodeButton('pass')
  expect(useAnnotationStore.getState().annotations).toMatchObject([
    { id, endFrame: 250 },
  ])
})

it('keeps the previous interval closed when undoing the next start and restores it on a second undo', async () => {
  await triggerCodeButton('pass')
  usePlaybackStore.setState({ currentFrame: 125 })
  await triggerCodeButton('shot')
  const { undo, redo } = useUndoStore.getState()
  await undo()
  expect(useAnnotationStore.getState().annotations).toMatchObject([
    { endFrame: 125 },
  ])
  expect(useCodeWindowStore.getState().pendingButtonId).toBeNull()
  await undo()
  expect(useCodeWindowStore.getState().pendingButtonId).toBe('pass')
  await redo()
  await redo()
  expect(useCodeWindowStore.getState().pendingButtonId).toBe('shot')
  expect(useAnnotationStore.getState().annotations).toMatchObject([
    { endFrame: 125 },
    { endFrame: null },
  ])
})

it('sends the recorded media times of both boundaries across a reconnect', async () => {
  useLiveStore.setState({
    status: 'running',
    liveIndex: { fps: 25, count: 0, ptsMs: [] },
  })
  usePlaybackStore.setState({ currentFrame: 1500, liveTimeMs: 60012 })
  await triggerCodeButton('pass')
  useLiveStore.setState({ recordedSeconds: 61 })
  usePlaybackStore.setState({ currentFrame: 1600, liveTimeMs: 64018 })
  await triggerCodeButton('pass')
  expect(commands.createAnnotation.mock.calls[0]?.[1].liveStartMs).toBe(60012)
  expect(commands.updateAnnotation.mock.calls[0]?.[1].liveEndMs).toBe(64018)
})
