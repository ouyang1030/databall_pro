import { act, fireEvent, render, screen, waitFor } from '@/test/test-utils'
import { listen } from '@tauri-apps/api/event'
import { save } from '@tauri-apps/plugin-dialog'
import type { Ref } from 'react'
import {
  commands,
  type AppPreferences,
  type Project,
} from '@/lib/tauri-bindings'
import type { FifaTimelineSummary } from '@/lib/bindings'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PitchPanel } from './PitchPanel'

vi.mock('./PitchCanvas', async () => {
  const { useImperativeHandle } = await import('react')
  return {
    PitchCanvas: ({
      appearance,
      ref,
    }: {
      appearance: string
      ref?: Ref<unknown>
    }) => {
      useImperativeHandle(ref, () => ({
        renderFrameAtTime: vi.fn(),
        restoreLiveFrame: vi.fn(),
        copyImage: vi.fn(),
      }))
      return <div data-testid="pitch-canvas" data-appearance={appearance} />
    },
  }
})

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(),
  save: vi.fn(),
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
  language: null,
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
      timelines: [],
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

describe('PitchPanel animation export', () => {
  let video: HTMLVideoElement
  let playing: boolean

  beforeEach(() => {
    vi.mocked(commands.loadPreferences).mockResolvedValue({
      status: 'ok',
      data: persisted,
    })
    useTrackingStore.getState().reset()
    useTrackingStore.setState({
      hasImportedTrackingData: true,
      importTrackingData: originalImportTrackingData,
    })
    useUIStore.setState({ codeWindowEmbedded: false })
    // Cancel at the save dialog: the default filename already carries the
    // playhead the export would render around.
    vi.mocked(save).mockReset().mockResolvedValue(null)

    playing = false
    video = document.createElement('video')
    Object.defineProperty(video, 'duration', { value: 120 })
    Object.defineProperty(video, 'paused', { get: () => !playing })
    video.pause = vi.fn(() => {
      playing = false
    })
    video.play = vi.fn(() => {
      playing = true
      return Promise.resolve()
    })
    document.body.appendChild(video)
  })

  afterEach(() => {
    video.remove()
  })

  function seekTo(seconds: number) {
    Object.defineProperty(video, 'currentTime', {
      value: seconds,
      configurable: true,
    })
  }

  async function chooseMenuItem(name: RegExp) {
    fireEvent.contextMenu(screen.getByTestId('pitch-canvas'))
    fireEvent.click(await screen.findByRole('menuitem', { name }))
  }

  const quickExport = () => chooseMenuItem(/Quick Export Animation/i)

  it('exports around the playhead at the click, not a stale dialog snapshot', async () => {
    render(<PitchPanel />)

    // Never opened the settings dialog: used to export around 0 s.
    seekTo(30)
    await quickExport()
    await waitFor(() => {
      expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({ defaultPath: 'pitch-animation-30s.mp4' })
      )
    })

    // Moved to another frame: used to repeat the previous range.
    seekTo(75)
    await quickExport()
    await waitFor(() => {
      expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({ defaultPath: 'pitch-animation-75s.mp4' })
      )
    })
  })

  it('keeps the video paused behind the dialog and resumes it on close', async () => {
    render(<PitchPanel />)
    seekTo(40)
    playing = true

    await chooseMenuItem(/Animation Export Settings/i)
    await screen.findByRole('dialog', { name: /Export Pitch Animation/i })
    expect(video.pause).toHaveBeenCalled()

    // A cancelled save leaves the dialog open, so playback must not restart.
    fireEvent.click(screen.getByRole('button', { name: /Save File/i }))
    await waitFor(() => {
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ defaultPath: 'pitch-animation-40s.mp4' })
      )
    })
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Save File/i })
      ).not.toBeDisabled()
    })
    expect(video.play).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    expect(video.play).toHaveBeenCalledTimes(1)
  })

  it('leaves a paused video paused when the dialog closes', async () => {
    render(<PitchPanel />)
    seekTo(40)

    await chooseMenuItem(/Animation Export Settings/i)
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    expect(video.play).not.toHaveBeenCalled()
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

  // Tauri sends the paths with drag-enter only: drag-over carries the
  // position alone. The panel's rect is empty here, so only (0, 0) is over it.
  it('shows the drop hint for a drag that enters the window elsewhere and moves over the pitch', async () => {
    render(<PitchPanel />)
    await waitFor(() => {
      expect(vi.mocked(listen)).toHaveBeenCalledWith(
        'tauri://drag-over',
        expect.any(Function)
      )
    })
    const handler = (name: string) =>
      vi
        .mocked(listen)
        .mock.calls.find(([eventName]) => eventName === name)?.[1] as (event: {
        payload: unknown
      }) => void
    const over = (x: number) =>
      act(async () => {
        handler('tauri://drag-over')({ payload: { position: { x, y: x } } })
      })

    await act(async () => {
      handler('tauri://drag-enter')({
        payload: { paths: ['/matches/delivery'], position: { x: 40, y: 40 } },
      })
    })
    expect(
      screen.queryByText('Drop CSV to replace provider tracking')
    ).not.toBeInTheDocument()

    await over(0)
    expect(
      screen.getByText('Drop CSV to replace provider tracking')
    ).toBeInTheDocument()

    await over(40)
    expect(
      screen.queryByText('Drop CSV to replace provider tracking')
    ).not.toBeInTheDocument()

    await over(0)
    expect(
      screen.getByText('Drop CSV to replace provider tracking')
    ).toBeInTheDocument()
  })

  it('drops preflight results from a previous project even after switching back', async () => {
    const initial = useProjectStore.getState().currentProject
    const preflight = await commands.preflightProviderBundle(['/matches/a.csv'])
    let finish!: () => void
    vi.mocked(commands.preflightProviderBundle).mockImplementationOnce(
      async () => {
        await new Promise<void>(resolve => {
          finish = resolve
        })
        return preflight
      }
    )
    await dropOnPitch('/matches/a.csv')
    await act(async () => {
      useProjectStore
        .getState()
        .setCurrentProject({ id: 'B', projectDir: '/B' } as Project)
      useProjectStore.getState().setCurrentProject(initial)
      finish()
    })
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('dismisses the replacement prompt when the project changes', async () => {
    const initial = useProjectStore.getState().currentProject
    await dropOnPitch('/matches/a.csv')
    await screen.findByRole('alertdialog')
    act(() =>
      useProjectStore
        .getState()
        .setCurrentProject({ id: 'B', projectDir: '/B' } as Project)
    )
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    act(() => useProjectStore.getState().setCurrentProject(initial))
  })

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
        timelines: [],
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

  describe('FIFA timelines', () => {
    const timeline: FifaTimelineSummary = {
      path: '/delivery/events/full.json',
      name: 'full.json',
      sizeBytes: 1,
      rowCount: 2,
      clipCount: 4,
      attributeCount: 70,
      teams: [{ code: 'AAA', side: 'home' }],
      counts: [
        { kind: 'phase', team: 'AAA', rows: 1, clips: 2, annotations: 2 },
        { kind: 'player', team: 'AAA', rows: 1, clips: 2, annotations: 3 },
      ],
    }
    const importFifaTimeline = vi.fn()
    const originalImportFifaTimeline =
      useAnnotationStore.getState().importFifaTimeline

    const fifaDelivery = (syncOffsetMs: number) => {
      useProjectStore.setState({
        currentProject: {
          id: 'project-1',
          projectDir: '/project',
          syncOffsetMs,
        } as Project,
      })
      vi.mocked(commands.preflightProviderBundle).mockResolvedValue({
        status: 'ok',
        data: {
          kind: 'fifa',
          matchId: '1',
          homeTeam: 'Home',
          awayTeam: 'Away',
          matchDate: null,
          frameRate: 50,
          files: [{ name: 'events.json', sizeBytes: 1 }],
          warnings: [],
          automaticIdentityMatches: 0,
          identityCandidates: [],
          csvSourceHint: null,
          timelines: [timeline],
        },
      })
    }

    beforeEach(() => {
      importFifaTimeline.mockReset().mockResolvedValue({
        created: [],
        replaced: [],
        matchedLabels: 99,
        playerLabels: 100,
        matchedPlayers: 2,
        playerRows: 2,
        outsideVideo: 0,
        replacedSeparators: 0,
        frameIndex: true,
      })
      useAnnotationStore.setState({ importFifaTimeline })
    })

    afterEach(() => {
      useAnnotationStore.setState({
        importFifaTimeline: originalImportFifaTimeline,
      })
      useProjectStore.setState({ currentProject: null })
    })

    it('imports the chosen rows after the provider import', async () => {
      const importTrackingData = vi.fn().mockResolvedValue('imported')
      useTrackingStore.setState({ importTrackingData })
      fifaDelivery(1_500)

      await dropOnPitch('/delivery')
      expect(
        await screen.findByText('FIFA timeline → annotations')
      ).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Replace Tracking' }))

      await waitFor(() => {
        expect(importFifaTimeline).toHaveBeenCalledWith(
          '/project',
          timeline.path,
          expect.objectContaining({
            kinds: ['phase', 'event', 'player'],
            teams: [{ code: 'AAA', side: 'home' }],
          })
        )
      })
      expect(importTrackingData).toHaveBeenCalled()
    })

    it('skips the follow-up timeline after changing projects mid-import', async () => {
      fifaDelivery(1500)
      const importTrackingData = vi.fn().mockImplementation(async () => {
        useProjectStore
          .getState()
          .setCurrentProject({ id: 'B', projectDir: '/B' } as Project)
        return 'imported'
      })
      useTrackingStore.setState({ importTrackingData })
      await dropOnPitch('/delivery')
      await screen.findByText('FIFA timeline → annotations')
      await act(async () => {
        fireEvent.click(
          screen.getByRole('button', { name: 'Replace Tracking' })
        )
      })
      expect(importTrackingData).toHaveBeenCalledOnce()
      expect(importFifaTimeline).not.toHaveBeenCalled()
    })

    it('imports no timeline when the provider import fails', async () => {
      const importTrackingData = vi.fn().mockResolvedValue('failed')
      useTrackingStore.setState({ importTrackingData })
      fifaDelivery(1_500)

      await dropOnPitch('/delivery')
      await screen.findByText('FIFA timeline → annotations')
      fireEvent.click(screen.getByRole('button', { name: 'Replace Tracking' }))

      await waitFor(() => expect(importTrackingData).toHaveBeenCalled())
      expect(importFifaTimeline).not.toHaveBeenCalled()
    })

    it('imports no timeline by default before the video is synchronized', async () => {
      const importTrackingData = vi.fn().mockResolvedValue('imported')
      useTrackingStore.setState({ importTrackingData })
      fifaDelivery(0)

      await dropOnPitch('/delivery')
      expect(
        await screen.findByText(/does not seem to be synchronized/)
      ).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Replace Tracking' }))

      await waitFor(() => expect(importTrackingData).toHaveBeenCalled())
      expect(importFifaTimeline).not.toHaveBeenCalled()
    })
  })

  it('ignores a dropped non-CSV file', async () => {
    const importTrackingData = vi.fn().mockResolvedValue('imported')
    useTrackingStore.setState({ importTrackingData })

    await dropOnPitch('/matches/provider.xlsx')

    expect(importTrackingData).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('takes a dropped folder whose name holds a dot', async () => {
    await dropOnPitch('/matches/Match 2026.01.01')

    expect(
      await screen.findByRole('alertdialog', {
        name: 'Replace Provider Tracking?',
      })
    ).toBeInTheDocument()
    expect(commands.preflightProviderBundle).toHaveBeenCalledWith([
      '/matches/Match 2026.01.01',
    ])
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
        timelines: [],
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

describe('PitchPanel formation settings popover', () => {
  beforeEach(() => {
    vi.mocked(commands.loadPreferences).mockResolvedValue({
      status: 'ok',
      data: persisted,
    })
    const home325 = [
      [-23, -15],
      [-25, 0],
      [-23, 15],
      [-6, -8],
      [-6, 8],
      [15, -24],
      [14, -11],
      [19, 0],
      [14, 11],
      [15, 24],
    ] as const
    const away541 = [
      [-18, -23],
      [-23, -11],
      [-24, 0],
      [-23, 11],
      [-18, 23],
      [-1, -20],
      [-2, -7],
      [-2, 7],
      [-1, 20],
      [22, 0],
    ] as const
    const frames = Array.from({ length: 16 }, (_, idx) => ({
      frameId: idx,
      timestamp: idx * 0.25,
      players: [
        ...home325.map(([x, y], pIdx) => ({
          playerId: `H${pIdx + 2}`,
          teamId: 'Home',
          side: 'home' as const,
          x,
          y,
        })),
        {
          playerId: 'H_gk',
          teamId: 'Home',
          side: 'home' as const,
          x: -50,
          y: 0,
        },
        ...away541.map(([x, y], pIdx) => ({
          playerId: `A${pIdx + 2}`,
          teamId: 'Away',
          side: 'away' as const,
          x: -x,
          y: -y,
        })),
        {
          playerId: 'A_gk',
          teamId: 'Away',
          side: 'away' as const,
          x: 50,
          y: 0,
        },
      ],
      ball: { x: 12, y: 0, z: null },
      team_possession: 'home',
    }))
    useTrackingStore.getState().reset()
    useTrackingStore.setState({
      hasImportedTrackingData: true,
      importTrackingData: originalImportTrackingData,
      frames,
    })
    useUIStore.setState({ codeWindowEmbedded: false })
  })

  it('keeps the two corner toolbars on opposite sides in RTL', async () => {
    render(<PitchPanel />)

    const overlays = await screen.findByRole('button', {
      name: /Detect Formation/i,
    })
    const appearance = screen.getByRole('button', {
      name: /Pitch appearance/i,
    })
    expect(overlays.closest('.absolute')).toHaveClass('start-4')
    expect(appearance.closest('.absolute')).toHaveClass('end-4')
  })

  it('floats formation settings on hover when active without an extra dropdown button', async () => {
    render(<PitchPanel />)

    const formationButton = await screen.findByRole('button', {
      name: /Detect Formation/i,
    })

    // Hovering while inactive must not open the settings panel.
    fireEvent.mouseEnter(formationButton)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 180))
    })
    expect(screen.queryByText('Possession Phase')).not.toBeInTheDocument()

    // Left-clicking turns formation on and opens the panel without a secondary button.
    fireEvent.click(formationButton)
    expect(useTrackingStore.getState().showFormation).toBe(true)
    expect(await screen.findByText('3-2-5')).toBeInTheDocument()
    expect(screen.getByText('5-4-1')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Full' })
    ).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'OOP' }))
    expect(useTrackingStore.getState().formationPhaseMode).toBe(
      'out_of_possession'
    )

    fireEvent.click(screen.getByRole('button', { name: '30s' }))
    expect(useTrackingStore.getState().formationWindowSec).toBe(30)

    fireEvent.click(
      screen.getByRole('switch', { name: /Show average role slots/i })
    )
    expect(useTrackingStore.getState().showFormationAnchors).toBe(true)

    // Leaving closes the panel; hovering back onto the active icon re-opens it.
    fireEvent.mouseLeave(formationButton)
    await waitFor(() => {
      expect(screen.queryByText('Possession Phase')).not.toBeInTheDocument()
    })

    fireEvent.mouseEnter(formationButton)
    expect(await screen.findByText('Possession Phase')).toBeInTheDocument()

    // Clicking the active icon turns formation off and closes the panel immediately.
    fireEvent.click(formationButton)
    expect(useTrackingStore.getState().showFormation).toBe(false)
    await waitFor(() => {
      expect(screen.queryByText('Possession Phase')).not.toBeInTheDocument()
    })
  })
})
