import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { DataExportDialog } from './DataExportDialog'
import { vi, describe, it, expect, beforeEach } from 'vitest'
import { mockProject } from '@/test/mocks'
import { save } from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import { usePlaybackStore } from '@/shared/stores/playbackStore'

const trackingStoreState = vi.hoisted(() => ({
  providerAnalysis: null as null | {
    teams: never[]
    players: never[]
    events: { eventId: string; eventType: string }[]
  },
}))

// Mock Project Store
vi.mock('@/shared/stores/projectStore', () => ({
  useProjectStore: vi.fn(selector =>
    selector({
      currentProject: {
        ...mockProject,
        projectDir: '/tmp/project',
        name: 'Test Proj',
      },
    })
  ),
}))

vi.mock('@/shared/stores/trackingStore', () => ({
  useTrackingStore: vi.fn(selector => selector(trackingStoreState)),
}))

import { commands } from '@/lib/tauri-bindings'

// Mock Tauri Commands
vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    exportFusedData: vi.fn().mockResolvedValue({
      status: 'ok',
      data: { rowCount: 10, droppedAnnotations: 0 },
    }),
    exportAnnotationsOnly: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: null }),
    exportProviderData: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
  },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))

// Mock Save Dialog
vi.mock('@tauri-apps/plugin-dialog', () => ({
  save: vi.fn().mockResolvedValue('/tmp/output.csv'),
}))

describe('DataExportDialog', () => {
  beforeEach(() => {
    trackingStoreState.providerAnalysis = null
    vi.clearAllMocks()
    usePlaybackStore.setState({ fps: 25, totalFrames: 250, duration: 10 })
  })

  async function chooseOutputPath() {
    fireEvent.click(screen.getByLabelText('Select output path'))
    await waitFor(() => {
      expect(
        screen.getByPlaceholderText('Select output location...')
      ).not.toHaveValue('')
    })
  }

  async function chooseFormat(label: string) {
    const formatSelect = screen.getAllByRole('combobox')[0]
    if (!formatSelect) throw new Error('Format select not found')
    fireEvent.click(formatSelect)
    fireEvent.click(await screen.findByRole('option', { name: label }))
  }

  it('shows only fused and annotation formats without provider events', async () => {
    render(<DataExportDialog open={true} onOpenChange={vi.fn()} />)

    const formatSelect = screen.getAllByRole('combobox')[0]
    if (!formatSelect) throw new Error('Format select not found')
    fireEvent.click(formatSelect)

    const options = await screen.findAllByRole('option')
    expect(options).toHaveLength(2)
    expect(options[0]).toHaveTextContent('Fused Data')
    expect(options[1]).toHaveTextContent('Annotations Only')
    expect(screen.queryByText('Event Data')).not.toBeInTheDocument()
    expect(
      screen.queryByText('Processed Provider Tracking')
    ).not.toBeInTheDocument()
  })

  /// CSV import activates a dataset with an empty event list; the dialog must
  /// treat that exactly like having no provider events at all.
  it('hides event data for a dataset that carries no events', async () => {
    trackingStoreState.providerAnalysis = { teams: [], players: [], events: [] }
    render(<DataExportDialog open={true} onOpenChange={vi.fn()} />)

    const formatSelect = screen.getAllByRole('combobox')[0]
    if (!formatSelect) throw new Error('Format select not found')
    fireEvent.click(formatSelect)

    const options = await screen.findAllByRole('option')
    expect(options).toHaveLength(2)
    expect(screen.queryByText('Event Data')).not.toBeInTheDocument()
  })

  it('adds event data for a dataset with canonical events', async () => {
    trackingStoreState.providerAnalysis = {
      teams: [],
      players: [],
      events: [{ eventId: 'event-0', eventType: 'pass' }],
    }
    render(<DataExportDialog open={true} onOpenChange={vi.fn()} />)

    const formatSelect = screen.getAllByRole('combobox')[0]
    if (!formatSelect) throw new Error('Format select not found')
    fireEvent.click(formatSelect)

    const options = await screen.findAllByRole('option')
    expect(options).toHaveLength(3)
    expect(options[0]).toHaveTextContent('Fused Data')
    expect(options[1]).toHaveTextContent('Event Data')
    expect(options[2]).toHaveTextContent('Annotations Only')
    expect(
      screen.queryByText('Processed Provider Tracking')
    ).not.toBeInTheDocument()
  })

  it('renders and triggers export', async () => {
    const onOpenChange = vi.fn()
    render(<DataExportDialog open={true} onOpenChange={onOpenChange} />)

    expect(screen.getByText('Export Data')).toBeInTheDocument()

    // Find input and verify empty initially
    const input = screen.getByPlaceholderText('Select output location...')
    expect(input).toHaveValue('')

    // Click file picker button
    const selectBtn = screen.getByLabelText('Select output path')
    fireEvent.click(selectBtn)

    // Wait for input to update with mocked path
    await waitFor(() => {
      expect(input).toHaveValue('/tmp/output.csv')
    })

    // Verify Export button is enabled (i18n key: export.exportButton => "Export")
    const exportBtn = screen.getByRole('button', { name: /^Export$/ })
    expect(exportBtn).not.toBeDisabled()

    // Click Export
    fireEvent.click(exportBtn)

    // Check Invoke (now includes videoFps parameter)
    await waitFor(() => {
      expect(commands.exportFusedData).toHaveBeenCalledWith(
        '/tmp/project',
        '/tmp/output.csv',
        expect.any(Number)
      )
    })

    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false)
    })
  })

  it('exports as JSON when selected', async () => {
    // Override save mock for this test
    vi.mocked(save).mockResolvedValueOnce('/tmp/output.json')

    const onOpenChange = vi.fn()
    render(<DataExportDialog open={true} onOpenChange={onOpenChange} />)

    // Change file type to JSON
    // The second combobox is the File Type selector
    const selects = screen.getAllByRole('combobox')
    const fileTypeSelect = selects[1]
    if (!fileTypeSelect) throw new Error('File type select not found')

    fireEvent.click(fileTypeSelect)

    // Select JSON from dropdown
    const jsonOption = await screen.findByText('JSON (.json)')
    fireEvent.click(jsonOption)

    // Click file picker button
    const selectBtn = screen.getByLabelText('Select output path')
    fireEvent.click(selectBtn)

    // Verify save was called with JSON filter
    await waitFor(() => {
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          filters: expect.arrayContaining([
            expect.objectContaining({
              name: 'JSON file',
              extensions: ['json'],
            }),
          ]),
        })
      )
    })

    // Click Export (i18n key: export.exportButton => "Export")
    const exportBtn = screen.getByRole('button', { name: /^Export$/ })
    expect(exportBtn).not.toBeDisabled()
    fireEvent.click(exportBtn)

    // Verify Backend Call with JSON path
    await waitFor(() => {
      expect(commands.exportFusedData).toHaveBeenCalledWith(
        '/tmp/project',
        '/tmp/output.json',
        expect.any(Number)
      )
    })

    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false)
    })
  })

  it('exports annotations over the player frame count', async () => {
    render(<DataExportDialog open={true} onOpenChange={vi.fn()} />)
    await chooseFormat('Annotations Only (Video Frames)')
    await chooseOutputPath()
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }))

    await waitFor(() => {
      expect(commands.exportAnnotationsOnly).toHaveBeenCalledWith(
        '/tmp/project',
        '/tmp/output.csv',
        250,
        25
      )
    })
  })

  it('exports provider events with the events kind', async () => {
    trackingStoreState.providerAnalysis = {
      teams: [],
      players: [],
      events: [{ eventId: 'event-0', eventType: 'pass' }],
    }
    render(<DataExportDialog open={true} onOpenChange={vi.fn()} />)
    await chooseFormat('Event Data')
    await chooseOutputPath()
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }))

    await waitFor(() => {
      expect(commands.exportProviderData).toHaveBeenCalledWith(
        '/tmp/project',
        '/tmp/output.csv',
        'events'
      )
    })
  })

  it('warns when annotations fall outside the tracking data', async () => {
    vi.mocked(commands.exportFusedData).mockResolvedValueOnce({
      status: 'ok',
      data: { rowCount: 10, droppedAnnotations: 3 },
    })
    render(<DataExportDialog open={true} onOpenChange={vi.fn()} />)
    await chooseOutputPath()
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }))

    await waitFor(() => {
      expect(toast.warning).toHaveBeenCalledWith(
        expect.stringContaining('3 annotations')
      )
    })
  })

  it('reports a backend error and stays open', async () => {
    vi.mocked(commands.exportFusedData).mockResolvedValueOnce({
      status: 'error',
      error: { type: 'Io', message: 'disk full' },
    })
    const onOpenChange = vi.fn()
    render(<DataExportDialog open={true} onOpenChange={onOpenChange} />)
    await chooseOutputPath()
    fireEvent.click(screen.getByRole('button', { name: /^Export$/ }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        'Export failed',
        expect.objectContaining({
          description: expect.stringContaining('disk full'),
        })
      )
    })
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })

  it('forgets the chosen path when reopened', async () => {
    const { rerender } = render(
      <DataExportDialog open={true} onOpenChange={vi.fn()} />
    )
    await chooseOutputPath()

    rerender(<DataExportDialog open={false} onOpenChange={vi.fn()} />)
    rerender(<DataExportDialog open={true} onOpenChange={vi.fn()} />)

    expect(
      screen.getByPlaceholderText('Select output location...')
    ).toHaveValue('')
  })
})
