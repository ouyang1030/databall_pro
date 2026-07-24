import { act, fireEvent, render, screen, waitFor } from '@/test/test-utils'
import { listen } from '@tauri-apps/api/event'
import { commands, type AppPreferences } from '@/lib/tauri-bindings'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore } from '@/store/ui-store'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PitchPanel } from './PitchPanel'

vi.mock('./PitchCanvas', () => ({
  PitchCanvas: ({ appearance }: { appearance: string }) => (
    <div data-testid="pitch-canvas" data-appearance={appearance} />
  ),
}))

vi.mock('@/features/sync/components/SyncControls', () => ({
  SyncControls: () => null,
}))

vi.mock('@/features/codewindow/components/CodeWindowPanel', () => ({
  CodeWindowPanel: () => null,
}))

const persisted: AppPreferences = {
  theme: 'dark',
  pitch_appearance: 'schematic',
  quick_pane_shortcut: null,
  language: null,
  check_for_updates: true,
  last_project_path: null,
}

const originalImportTrackingData =
  useTrackingStore.getState().importTrackingData

describe('PitchPanel appearance control', () => {
  beforeEach(() => {
    vi.mocked(commands.loadPreferences).mockResolvedValue({
      status: 'ok',
      data: persisted,
    })
    vi.mocked(commands.savePreferences).mockResolvedValue({
      status: 'ok',
      data: null,
    })
    useTrackingStore.getState().reset()
    useTrackingStore.setState({
      hasImportedTrackingData: true,
      importTrackingData: originalImportTrackingData,
    })
    useUIStore.setState({ codeWindowEmbedded: false })
    vi.mocked(listen).mockClear()
  })

  it('switches directly from the default Schematic palette to Grass', async () => {
    render(<PitchPanel />)

    const paletteButton = await screen.findByRole('button', {
      name: /Pitch appearance: Schematic/i,
    })
    expect(screen.getByTestId('pitch-canvas')).toHaveAttribute(
      'data-appearance',
      'schematic'
    )

    fireEvent.click(paletteButton)

    expect(screen.getByTestId('pitch-canvas')).toHaveAttribute(
      'data-appearance',
      'grass'
    )
    await waitFor(() => {
      expect(commands.savePreferences).toHaveBeenCalledWith({
        ...persisted,
        pitch_appearance: 'grass',
      })
    })
  })

  it('rolls back to Schematic when the preference cannot be saved', async () => {
    vi.mocked(commands.savePreferences).mockResolvedValue({
      status: 'error',
      error: 'read-only preferences',
    })
    render(<PitchPanel />)

    fireEvent.click(
      await screen.findByRole('button', {
        name: /Pitch appearance: Schematic/i,
      })
    )

    await waitFor(() => {
      expect(commands.savePreferences).toHaveBeenCalled()
      expect(screen.getByTestId('pitch-canvas')).toHaveAttribute(
        'data-appearance',
        'schematic'
      )
    })
  })
})

describe('PitchPanel provider CSV replacement', () => {
  beforeEach(() => {
    vi.mocked(commands.loadPreferences).mockResolvedValue({
      status: 'ok',
      data: persisted,
    })
    useTrackingStore.getState().reset()
    useTrackingStore.setState({
      hasImportedTrackingData: true,
      frames: [
        { frameId: 1, timestamp: 0, players: [], ball: null },
        { frameId: 2, timestamp: 0.04, players: [], ball: null },
      ],
      importTrackingData: originalImportTrackingData,
    })
    useUIStore.setState({ codeWindowEmbedded: false })
    vi.mocked(listen).mockClear()
  })

  async function dropOnPitch(path: string) {
    render(<PitchPanel />)
    await waitFor(() => {
      expect(vi.mocked(listen)).toHaveBeenCalledWith(
        'tauri://drag-drop',
        expect.any(Function)
      )
    })
    const dropCall = vi
      .mocked(listen)
      .mock.calls.find(([eventName]) => eventName === 'tauri://drag-drop')
    const onDrop = dropCall?.[1] as (event: {
      payload: { paths: string[]; position: { x: number; y: number } }
    }) => void

    act(() => {
      onDrop({
        payload: { paths: [path], position: { x: 0, y: 0 } },
      })
    })
  }

  it('requires confirmation before replacing loaded provider data', async () => {
    const importTrackingData = vi.fn().mockResolvedValue('imported')
    useTrackingStore.setState({ importTrackingData })

    await dropOnPitch('/matches/new-provider.csv')

    expect(
      await screen.findByRole('alertdialog', {
        name: 'Replace Provider Tracking?',
      })
    ).toBeInTheDocument()
    expect(screen.getByText(/new-provider\.csv/)).toBeInTheDocument()
    expect(screen.getByText(/Video AI tracking/)).toBeInTheDocument()
    expect(importTrackingData).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Replace Tracking' }))

    await waitFor(() => {
      expect(importTrackingData).toHaveBeenCalledWith(
        '/matches/new-provider.csv'
      )
    })
  })

  it('leaves current provider data untouched when replacement is cancelled', async () => {
    const importTrackingData = vi.fn().mockResolvedValue('imported')
    useTrackingStore.setState({ importTrackingData })

    await dropOnPitch('/matches/wrong.csv')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    await waitFor(() => {
      expect(
        screen.queryByRole('alertdialog', {
          name: 'Replace Provider Tracking?',
        })
      ).not.toBeInTheDocument()
    })
    expect(importTrackingData).not.toHaveBeenCalled()
  })

  it('keeps Pitch visible under a refresh status overlay', () => {
    useTrackingStore.setState({
      isImporting: true,
      importPhase: 'refreshing',
    })

    render(<PitchPanel />)

    expect(screen.getByTestId('pitch-canvas')).toBeInTheDocument()
    expect(screen.getByText('Refreshing Pitch data...')).toBeInTheDocument()
  })

  it('imports directly when Pitch has no provider data yet', async () => {
    const importTrackingData = vi.fn().mockResolvedValue('imported')
    useTrackingStore.setState({
      hasImportedTrackingData: false,
      frames: [],
      importTrackingData,
    })

    await dropOnPitch('/matches/first-provider.csv')

    await waitFor(() => {
      expect(importTrackingData).toHaveBeenCalledWith(
        '/matches/first-provider.csv'
      )
    })
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('ignores a dropped non-CSV file', async () => {
    const importTrackingData = vi.fn().mockResolvedValue('imported')
    useTrackingStore.setState({ importTrackingData })

    await dropOnPitch('/matches/provider.xlsx')

    expect(importTrackingData).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })
})
