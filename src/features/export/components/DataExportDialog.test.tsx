import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { save } from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import { commands } from '@/lib/tauri-bindings'
import type { Annotation } from '@/lib/bindings'
import { mockAnnotation, mockProject } from '@/test/mocks'
import { useClipPlaylistStore } from '@/features/timeline/stores/clipPlaylistStore'
import { NO_FILTER } from '@/features/timeline/utils/timelineFilter'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { DataExportDialog } from './DataExportDialog'

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    loadDataExportRows: vi.fn(),
    exportAnnotationList: vi.fn(),
    exportAnnotationsOnly: vi.fn(),
    exportProviderData: vi.fn(),
    exportFusedData: vi.fn(),
  },
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn() }))

const annotation = (id: string, change: Partial<Annotation>): Annotation => ({
  ...mockAnnotation,
  id,
  projectId: 'p',
  category: 'In Possession',
  subcategory: 'Build up',
  label: '',
  ...change,
})
const own = annotation('own', { startFrame: 50, endFrame: 100, team: 'home' })
const press = annotation('press', {
  startFrame: 200,
  endFrame: 250,
  subcategory: 'Press',
  team: 'away',
})
const phase = annotation('phase', {
  startFrame: 25,
  endFrame: 75,
  subcategory: 'BUILD UP',
  coderId: 'FIFA',
  schemeVersion: 'FIFA-phase-v2',
  team: 'home',
})
const throwIn = annotation('throw', {
  startFrame: 10,
  endFrame: null,
  category: 'THROW IN',
  subcategory: null,
  label: 'THROW IN',
  coderId: 'FIFA',
  schemeVersion: 'FIFA-event-v2',
  team: 'away',
})

function setRows(trackingFrames: number, providerEvents: number) {
  vi.mocked(commands.loadDataExportRows).mockResolvedValue({
    status: 'ok',
    data: { trackingFrames, providerEvents },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  setRows(1000, 0)
  vi.mocked(save).mockResolvedValue('/tmp/output.csv')
  vi.mocked(commands.exportAnnotationList).mockResolvedValue({
    status: 'ok',
    data: null,
  })
  vi.mocked(commands.exportAnnotationsOnly).mockResolvedValue({
    status: 'ok',
    data: null,
  })
  vi.mocked(commands.exportProviderData).mockResolvedValue({
    status: 'ok',
    data: {} as never,
  })
  vi.mocked(commands.exportFusedData).mockResolvedValue({
    status: 'ok',
    data: { rowCount: 1000, droppedAnnotations: 0 },
  })
  useProjectStore.setState({
    currentProject: {
      ...mockProject,
      id: 'p',
      name: 'Test Proj',
      projectDir: '/project',
    },
  })
  useAnnotationStore.setState({ annotations: [own, press, phase, throwIn] })
  useCodeWindowStore.setState({ pendingAnnotationId: null })
  usePlaybackStore.setState({ fps: 25, totalFrames: 250, frameIndex: null })
  useTrackingStore.setState({ providerAnalysis: null })
  useUIStore.setState({ timelineFilters: {} })
  useClipPlaylistStore.setState({ playlist: null })
})

async function open(onOpenChange = vi.fn()) {
  const view = render(<DataExportDialog open onOpenChange={onOpenChange} />)
  // The rows of the dataset are in.
  await waitFor(() =>
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument()
  )
  return { ...view, onOpenChange }
}

const table = (name: RegExp) => screen.getByRole('radio', { name })
const chooseTable = (name: RegExp) => fireEvent.click(table(name))

const exportButton = () => screen.getByRole('button', { name: 'Export…' })

async function exportFile() {
  fireEvent.click(exportButton())
  // Either ends an export.
  await waitFor(() =>
    expect([
      ...vi.mocked(toast.success).mock.calls,
      ...vi.mocked(toast.error).mock.calls,
    ]).toHaveLength(1)
  )
}

const exportedIds = () =>
  vi.mocked(commands.exportAnnotationList).mock.lastCall?.[2]

describe('the tables', () => {
  it('start with the annotation list, each with its unit and rows', async () => {
    await open()
    expect(table(/^Annotation List/)).toBeChecked()
    expect(table(/One row per annotation ?4 rows/)).toBeEnabled()
    expect(table(/^Frame-by-frame Annotations.*[^\d]250 rows/)).toBeEnabled()
    expect(table(/^Fused Data.*[^\d]1,000 rows/)).toBeEnabled()
    expect(screen.queryByRole('radio', { name: /^Event Data/ })).toBeNull()
  })

  it('offers event data by the raw events of the dataset', async () => {
    setRows(1000, 1)
    await open()
    expect(table(/^Event Data.*[^\d]1 rows/)).toBeEnabled()
    chooseTable(/^Event Data/)
    await exportFile()
    expect(commands.exportProviderData).toHaveBeenCalledWith(
      '/project',
      '/tmp/output.csv',
      'events'
    )
  })

  it('say why they cannot be exported', async () => {
    setRows(0, 0)
    useAnnotationStore.setState({ annotations: [] })
    await open()
    expect(table(/^Annotation List.*no annotations/)).toBeDisabled()
    expect(table(/^Fused Data.*no tracking data/)).toBeDisabled()
    expect(table(/^Frame-by-frame Annotations/)).toBeChecked()
  })

  it('do not call data that cannot be read missing', async () => {
    vi.mocked(commands.loadDataExportRows).mockResolvedValue({
      status: 'error',
      error: { type: 'Database', message: 'Database not initialized' },
    })
    await open()
    expect(table(/^Fused Data.*could not be read/)).toBeDisabled()
    expect(screen.queryByText(/no tracking data/)).toBeNull()
    expect(table(/^Annotation List/)).toBeEnabled()
  })

  it('wait for the video, whose frame rate the times need', async () => {
    usePlaybackStore.setState({ totalFrames: 0 })
    await open()
    expect(table(/^Annotation List.*not loaded/)).toBeDisabled()
    expect(table(/^Frame-by-frame Annotations.*not loaded/)).toBeDisabled()
    expect(table(/^Fused Data/)).toBeChecked()
  })

  it('other than the list say nothing of a filter that is not in use', async () => {
    await open()
    chooseTable(/^Frame-by-frame Annotations/)
    expect(screen.queryByText(/filter does not change/)).toBeNull()
  })

  it('other than the list hold everything, whatever the filter', async () => {
    useUIStore.setState({
      timelineFilters: { p: { ...NO_FILTER, team: 'home' } },
    })
    await open()
    chooseTable(/^Frame-by-frame Annotations/)
    expect(screen.getByText(/filter does not change/)).toBeInTheDocument()
    expect(screen.queryByText(/Timeline filter/)).toBeNull()
    await exportFile()
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: 'Test_Proj_annotations.csv' })
    )
    expect(commands.exportAnnotationsOnly).toHaveBeenCalledWith(
      '/project',
      '/tmp/output.csv',
      250,
      25
    )
  })

  it('warns of annotations outside the tracking data', async () => {
    vi.mocked(commands.exportFusedData).mockResolvedValueOnce({
      status: 'ok',
      data: { rowCount: 10, droppedAnnotations: 3 },
    })
    await open()
    chooseTable(/^Fused Data/)
    await exportFile()
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        expect.stringContaining('3 annotations')
      )
    )
  })
})

describe('the annotation list', () => {
  it('holds every source without a filter, in the order of the video', async () => {
    const { onOpenChange } = await open()
    expect(
      screen.getByRole('radio', { name: 'All annotations (4)' })
    ).toBeChecked()
    expect(
      screen.getAllByRole('region').map(region => region.ariaLabel)
    ).toEqual(['My annotations', 'FIFA phases', 'FIFA events'])
    await exportFile()
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: 'Test_Proj_annotation_list.csv' })
    )
    expect(commands.exportAnnotationList).toHaveBeenCalledWith(
      '/project',
      '/tmp/output.csv',
      ['throw', 'phase', 'own', 'press'],
      25
    )
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('starts with the Timeline’s filter when there is one', async () => {
    useUIStore.setState({
      timelineFilters: { p: { ...NO_FILTER, team: 'home' } },
    })
    // Drawn on the Timeline because it is selected, but it does not pass.
    useAnnotationStore.setState({ selectedAnnotationId: 'press' })
    await open()
    expect(
      screen.getByRole('radio', { name: 'Timeline filter (2)' })
    ).toBeChecked()
    expect(
      screen.getByRole('button', { name: 'Remove Home' })
    ).toBeInTheDocument()
    await exportFile()
    expect(exportedIds()).toEqual(['phase', 'own'])
  })

  it('follows a change of the filter while it is open', async () => {
    useUIStore.setState({
      timelineFilters: { p: { ...NO_FILTER, team: 'home' } },
    })
    await open()
    act(() =>
      useUIStore.getState().setTimelineFilter('p', {
        ...NO_FILTER,
        sources: ['event'],
      })
    )
    await exportFile()
    expect(exportedIds()).toEqual(['throw'])
  })

  it('leaves out single annotations and whole sources', async () => {
    await open()
    fireEvent.click(screen.getByRole('checkbox', { name: /Press$/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'FIFA events' }))
    const mine = screen.getByRole('region', { name: 'My annotations' })
    expect(within(mine).getByText('1 / 2')).toBeInTheDocument()
    expect(
      within(mine).getByRole('checkbox', { name: 'My annotations' })
    ).toBePartiallyChecked()
    expect(table(/^Annotation List.*[^\d]2 rows/)).toBeChecked()
    await exportFile()
    expect(exportedIds()).toEqual(['phase', 'own'])
  })

  it('cannot be exported empty', async () => {
    useAnnotationStore.setState({ annotations: [own] })
    await open()
    fireEvent.click(screen.getByRole('checkbox', { name: 'My annotations' }))
    expect(exportButton()).toBeDisabled()
  })

  it('writes nothing without a place to save it', async () => {
    vi.mocked(save).mockResolvedValue(null)
    const { onOpenChange } = await open()
    fireEvent.click(exportButton())
    await act(async () => undefined)
    expect(commands.exportAnnotationList).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(exportButton()).toBeEnabled()
  })

  it('leaves out the one being recorded and other projects’', async () => {
    useCodeWindowStore.setState({ pendingAnnotationId: 'press' })
    useAnnotationStore.setState({
      annotations: [own, press, { ...own, id: 'other', projectId: 'q' }],
    })
    await open()
    await exportFile()
    expect(exportedIds()).toEqual(['own'])
  })

  it('takes the playing list as it was, in its order', async () => {
    useClipPlaylistStore.setState({
      playlist: {
        projectId: 'p',
        source: { row: null, column: null },
        ids: ['press', 'gone', 'throw'],
        index: 2,
        range: { start: 0, end: 1 },
      },
    })
    await open()
    // The list ends when the playhead moves away.
    act(() => useClipPlaylistStore.setState({ playlist: null }))
    fireEvent.click(screen.getByRole('radio', { name: 'Playing list (2)' }))
    expect(
      screen.getByText('1 annotations of the list no longer exist')
    ).toBeInTheDocument()
    await exportFile()
    expect(exportedIds()).toEqual(['press', 'throw'])
  })

  it('asks to look at the list again when an annotation is gone', async () => {
    vi.mocked(commands.exportAnnotationList).mockResolvedValueOnce({
      status: 'error',
      error: { type: 'NotFound', message: 'Annotation own' },
    })
    const { onOpenChange } = await open()
    await exportFile()
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Export failed', {
        description: expect.stringContaining('Check the list'),
      })
    )
    expect(onOpenChange).not.toHaveBeenCalled()
  })
})

it('forgets its choices when it opens again', async () => {
  const { rerender } = await open()
  fireEvent.click(screen.getByRole('checkbox', { name: 'FIFA events' }))
  rerender(<DataExportDialog open={false} onOpenChange={vi.fn()} />)
  rerender(<DataExportDialog open onOpenChange={vi.fn()} />)
  expect(
    await screen.findByRole('checkbox', { name: 'FIFA events' })
  ).toBeChecked()
})
