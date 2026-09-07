import { act, fireEvent, render, screen, waitFor } from '@/test/test-utils'
import { listen } from '@tauri-apps/api/event'
import { commands, type AppPreferences } from '@/lib/tauri-bindings'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore } from '@/shared/stores/uiStore'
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

function mockCanonicalPreflight() {
  vi.mocked(commands.preflightProviderBundle).mockResolvedValue({
    status: 'ok',
    data: {
      kind: 'canonical_csv',
      matchId: null,
      homeTeam: null,
      awayTeam: null,
      matchDate: null,
      frameRate: 0,
      files: [{ name: 'provider.csv', sizeBytes: 0 }],
      warnings: [],
      automaticIdentityMatches: 0,
      identityCandidates: [],
      csvSourceHint: null,
    },
  })
}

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
    mockCanonicalPreflight()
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
    mockCanonicalPreflight()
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

    await act(async () => {
      onDrop({
        payload: { paths: [path], position: { x: 0, y: 0 } },
      })
      await Promise.resolve()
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
        ['/matches/new-provider.csv'],
        [],
        { homeTeam: null, awayTeam: null }
      )
    })
  })

  it('leaves current provider data untouched when replacement is cancelled', async () => {
    const importTrackingData = vi.fn().mockResolvedValue('imported')
    useTrackingStore.setState({ importTrackingData })

    await dropOnPitch('/matches/wrong.csv')
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))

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

  it('shows preflight before the first provider import', async () => {
    const importTrackingData = vi.fn().mockResolvedValue('imported')
    useTrackingStore.setState({
      hasImportedTrackingData: false,
      frames: [],
      importTrackingData,
    })

    await dropOnPitch('/matches/first-provider.csv')
    expect(
      await screen.findByRole('alertdialog', {
        name: 'Import Provider Data?',
      })
    ).toBeInTheDocument()
    expect(importTrackingData).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Import Data' }))

    await waitFor(() => {
      expect(importTrackingData).toHaveBeenCalledWith(
        ['/matches/first-provider.csv'],
        [],
        { homeTeam: null, awayTeam: null }
      )
    })
  })

  it('requires an explicit resolution for non-automatic player matches', async () => {
    const importTrackingData = vi.fn().mockResolvedValue('imported')
    useTrackingStore.setState({ importTrackingData })
    vi.mocked(commands.preflightProviderBundle).mockResolvedValue({
      status: 'ok',
      data: {
        kind: 'opta_f24_tracab_25',
        matchId: 'match-1',
        homeTeam: 'Ajax',
        awayTeam: 'PSV',
        matchDate: '2026-05-02',
        frameRate: 25,
        files: [
          { name: 'opta_f7.xml', sizeBytes: 100 },
          { name: 'tracab_tracking.dat', sizeBytes: 200 },
        ],
        warnings: [],
        automaticIdentityMatches: 40,
        csvSourceHint: null,
        identityCandidates: [
          {
            identityLinkId: 'candidate-1',
            leftPlayerId: 'p17',
            leftName: 'Example Player',
            leftJersey: 7,
            leftTeamId: 't1',
            rightPlayerId: '17',
            rightName: 'Example Player',
            rightJersey: 7,
            rightTeamId: '1',
            method: 'jersey',
            confidence: 0.9,
            status: 'proposed',
          },
          {
            identityLinkId: 'candidate-2',
            leftPlayerId: 'p17',
            leftName: 'Example Player',
            leftJersey: 7,
            leftTeamId: 't1',
            rightPlayerId: '27',
            rightName: 'Other Player',
            rightJersey: 7,
            rightTeamId: '1',
            method: 'jersey',
            confidence: 0.7,
            status: 'ambiguous',
          },
        ],
      },
    })

    await dropOnPitch('/matches/ajax-psv')

    expect(
      await screen.findByText('Confirm player matches')
    ).toBeInTheDocument()
    expect(screen.getByText(/40 high-confidence matches/)).toBeInTheDocument()
    expect(importTrackingData).not.toHaveBeenCalled()

    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: '17' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Replace Tracking' }))

    await waitFor(() => {
      expect(importTrackingData).toHaveBeenCalledWith(
        ['/matches/ajax-psv'],
        [{ leftPlayerId: 'p17', rightPlayerId: '17' }],
        { homeTeam: 'Ajax', awayTeam: 'PSV' }
      )
    })
  })

  it('ignores a dropped non-CSV file', async () => {
    const importTrackingData = vi.fn().mockResolvedValue('imported')
    useTrackingStore.setState({ importTrackingData })

    await dropOnPitch('/matches/provider.xlsx')

    expect(importTrackingData).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('displays databallpy csv hint and allows editing team names', async () => {
    const importTrackingData = vi.fn().mockResolvedValue('imported')
    useTrackingStore.setState({ importTrackingData })

    vi.mocked(commands.preflightProviderBundle).mockResolvedValue({
      status: 'ok',
      data: {
        kind: 'canonical_csv',
        matchId: null,
        homeTeam: null,
        awayTeam: null,
        matchDate: null,
        frameRate: 25,
        files: [{ name: 'databallpy_export.csv', sizeBytes: 1000 }],
        warnings: [],
        automaticIdentityMatches: 0,
        identityCandidates: [],
        csvSourceHint: 'databallpy',
      },
    })

    await dropOnPitch('/matches/databallpy_export.csv')

    expect(
      await screen.findByText('databallpy csv · 25 Hz · 1 files')
    ).toBeInTheDocument()

    const homeInput = screen.getByPlaceholderText('Home Team')
    const awayInput = screen.getByPlaceholderText('Away Team')
    fireEvent.change(homeInput, { target: { value: 'Team A' } })
    fireEvent.change(awayInput, { target: { value: 'Team B' } })

    fireEvent.click(screen.getByRole('button', { name: 'Replace Tracking' }))

    await waitFor(() => {
      expect(importTrackingData).toHaveBeenCalled()
    })
  })
})
