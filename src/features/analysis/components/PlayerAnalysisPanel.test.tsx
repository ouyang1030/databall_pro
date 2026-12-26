import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mockAnalysis, mockAnnotation, mockProject } from '@/test/mocks'
import { useUIStore } from '@/shared/stores/uiStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { commands } from '@/lib/tauri-bindings'
import type { PlayerAnalysis, PlayerScope } from '@/lib/bindings'
import { NO_FILTER } from '@/features/timeline/utils/timelineFilter'
import i18n from '@/i18n/config'
import { useDataClock } from '../hooks/useDataClock'
import { NOT_COMPARED, usePlayerComparison } from '../hooks/usePlayerComparison'
import { usePlayers } from '../hooks/usePlayers'
import { useDatasetVersion, usePlayerScope } from '../hooks/useScope'
import { PlayerAnalysisPanel } from './PlayerAnalysisPanel'
import { ScopeBar } from './ScopeBar'

vi.mock('@/lib/tauri-bindings', () => import('@/lib/bindings'))

const row = (values: Partial<PlayerScope>): PlayerScope => ({
  seconds: 10,
  rejectedSeconds: 0,
  metres: 50,
  fastMetres: 5,
  turnSeconds: 8,
  accelerationSeconds: 9,
  actions: [],
  clips: [],
  grid: [],
  regionSeconds: 0,
  eachRegionSeconds: [],
  outsideSeconds: 0,
  ...values,
})
const answer = (
  rows: PlayerScope[],
  more: Partial<PlayerAnalysis> = {}
): Awaited<ReturnType<typeof commands.analyzePlayer>> => ({
  status: 'ok',
  data: {
    datasetId: 'd',
    hz: 25,
    needsConfirmation: false,
    rejectedPeriods: [],
    rows,
    ...more,
  },
})
/** The panel below the conditions, as in the dialog. */
function Panel({ playerId }: { playerId: string }) {
  const scope = usePlayerScope()
  const players = usePlayers()
  const player = players.find(p => p.playerId === playerId)!
  return (
    <>
      <ScopeBar
        shared={scope.shared}
        range={scope.range}
        isUnmapped={!useDataClock().toVideo}
      />
      <PlayerAnalysisPanel
        key={playerId}
        player={player}
        comparison={usePlayerComparison(
          scope,
          player,
          players,
          NOT_COMPARED,
          vi.fn()
        )}
        onJump={vi.fn()}
      />
    </>
  )
}
function Versioned({ playerId }: { playerId: string }) {
  return <Panel key={useDatasetVersion()} playerId={playerId} />
}
const panel = (playerId = '9') => <Versioned playerId={playerId} />
/** Limits the time to two phases, whose rows follow that of both. */
async function showPhases() {
  const [press] = useAnnotationStore.getState().annotations
  const build = { ...press!, id: 'b', category: 'Build', startFrame: 0 }
  useAnnotationStore.setState({ annotations: [press!, build] })
  useUIStore.getState().setTimelineFilter(mockProject.id, {
    ...NO_FILTER,
    codes: ['Press', 'Build'].map(name => ({ source: null, path: [name] })),
  })
  render(panel())
  fireEvent.click(screen.getByRole('checkbox'))
  await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(4))
}
/** The cells of each row, its name first, without the header row. */
const cells = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map(r => [...r.children] as HTMLElement[])
const texts = () => cells().map(r => r.map(c => c.textContent))

beforeEach(() => {
  useProjectStore.setState({ currentProject: mockProject })
  useTrackingStore.setState({
    extent: { startTimestamp: 0, endTimestamp: 5900, frameCount: 59000 },
    driftRate: 1,
    syncOffset: 0,
    trackedPlayers: ['9', '10'].map(playerId => ({
      playerId,
      teamId: 'home',
      side: 'home',
    })),
    providerAnalysis: {
      ...mockAnalysis,
      periodStarts: [
        [1, 0],
        [2, 2900],
      ],
    },
  })
  usePlaybackStore.setState({ frameIndex: { fps: 10, count: 0, ptsMs: [] } })
  useAnnotationStore.setState({
    annotations: [
      {
        ...mockAnnotation,
        projectId: mockProject.id,
        category: 'Press',
        startFrame: 8980,
        endFrame: 9080,
      },
    ],
  })
  useUIStore.getState().setTimelineFilter(mockProject.id, {
    ...NO_FILTER,
    time: '0-15',
    codes: [{ source: null, path: ['Press'] }],
  })
  vi.spyOn(commands, 'analyzePlayer').mockImplementation(async (_, r) => ({
    status: 'ok',
    data: {
      datasetId: 'd',
      hz: 25,
      needsConfirmation: false,
      rejectedPeriods: [],
      rows: r.scopes.map(() => row({})),
    },
  }))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useUIStore.setState({ timelineFilters: {} })
  useProjectStore.setState(useProjectStore.getInitialState())
  useTrackingStore.setState(useTrackingStore.getInitialState())
  useAnnotationStore.setState(useAnnotationStore.getInitialState())
  usePlaybackStore.setState(usePlaybackStore.getInitialState())
})
it('clips the annotations to the chosen minutes, also after a sync, and never broadens a lost code', async () => {
  render(panel())
  const last = () =>
    vi.mocked(commands.analyzePlayer).mock.calls.at(-1)?.[1].scopes
  await screen.findByText('300.0')
  expect(last()).toEqual([[[0, 900000]]])
  fireEvent.click(screen.getByRole('checkbox'))
  await waitFor(() =>
    expect(last()).toEqual([[[898000, 900000]], [[898000, 900000]]])
  )
  act(() => useTrackingStore.setState({ syncOffset: 1 }))
  await waitFor(() =>
    expect(last()).toEqual([[[899000, 900000]], [[899000, 900000]]])
  )
  act(() => useAnnotationStore.setState({ annotations: [] }))
  await waitFor(() => expect(last()).toEqual([[]]))
})
it('counts the time of every chosen source', async () => {
  const fifa = (kind: string, startFrame: number) => ({
    ...mockAnnotation,
    id: kind,
    projectId: mockProject.id,
    category: 'Press',
    coderId: 'FIFA',
    schemeVersion: `FIFA-${kind}-v2`,
    startFrame,
    endFrame: startFrame + 100,
  })
  useAnnotationStore.setState(state => ({
    annotations: [...state.annotations, fifa('phase', 0), fifa('event', 1000)],
  }))
  const codes = [null, 'phase' as const, 'event' as const].map(source => ({
    source,
    path: ['Press'],
  }))
  const filter = { ...NO_FILTER, codes }
  useUIStore.getState().setTimelineFilter(mockProject.id, filter)
  render(panel())
  const total = () =>
    vi.mocked(commands.analyzePlayer).mock.calls.at(-1)?.[1].scopes[0]
  fireEvent.click(screen.getByRole('checkbox'))
  // Yours and the phases until others are chosen.
  await waitFor(() =>
    expect(total()).toEqual([
      [0, 10000],
      [898000, 908000],
    ])
  )
  act(() =>
    useUIStore.getState().setTimelineFilter(mockProject.id, {
      ...filter,
      sources: [null, 'phase', 'event'],
    })
  )
  await waitFor(() =>
    expect(total()).toEqual([
      [0, 10000],
      [100000, 110000],
      [898000, 908000],
    ])
  )
})
it('says so when the filter leaves the player out', async () => {
  useTrackingStore.setState(s => ({
    providerAnalysis: {
      ...s.providerAnalysis!,
      teams: [
        { teamId: '20', side: 'Home', name: 'Reds' },
        { teamId: '10', side: 'Away', name: 'Blues' },
      ],
    },
  }))
  vi.mocked(commands.analyzePlayer).mockResolvedValue(
    answer([row({ seconds: 0, turnSeconds: 0 })])
  )
  render(panel())
  act(() =>
    useUIStore
      .getState()
      .setTimelineFilter(mockProject.id, { ...NO_FILTER, team: 'away' })
  )
  await waitFor(() => expect(texts()[0]?.[6]).toBe('— Not in the chosen team'))
})

it('divides by valid time, switching distances but never the counts', async () => {
  const dec = { startMs: 1, endMs: 2, peakMs: 1, value: -4, speeds: null }
  const actions = [{ kind: 'DEC', ...dec }]
  vi.mocked(commands.analyzePlayer).mockResolvedValue(
    answer([
      row({ seconds: 600, metres: 1380, fastMetres: 180, actions }),
      row({ seconds: 480, metres: 1040, fastMetres: 120, actions }),
      row({ seconds: 120, metres: 340, fastMetres: 60 }),
    ])
  )
  await showPhases()
  const asked = vi.mocked(commands.analyzePlayer).mock.calls.length
  const column = (i: number) => texts().map(r => r[i])
  expect(column(1)).toEqual(['10:00.0', '8:00.0', '2:00.0'])
  expect(column(2)).toEqual(['138.0', '130.0', '170.0'])
  expect(column(3)).toEqual(['18.0', '15.0', '30.0'])
  const counts = column(5)
  fireEvent.click(screen.getByRole('radio', { name: 'm' }))
  expect(column(2)).toEqual(['1380.0', '1040.0', '340.0'])
  expect(column(3)).toEqual(['180.0', '120.0', '60.0'])
  expect(column(5)).toEqual(counts)
  expect(commands.analyzePlayer).toHaveBeenCalledTimes(asked)
})
it('tells a count of zero from a search that could not run', async () => {
  const none = { accelerationSeconds: 0, turnSeconds: 0 }
  vi.mocked(commands.analyzePlayer).mockResolvedValue(
    answer([
      row({ turnSeconds: 0 }),
      row({ ...none, rejectedSeconds: 10 }),
      row({ ...none, seconds: 0, metres: 0, fastMetres: 0 }),
    ])
  )
  await showPhases()
  expect(texts().map(r => r.slice(2))).toEqual([
    ['300.0', '30.0', '0', '0', '— Too short to detect'],
    ['300.0', '30.0', ...Array<string>(3).fill('— Cadence too low or uneven')],
    ['—', '—', ...Array<string>(3).fill('— No valid tracking')],
  ])
})
it('names the periods that the counts leave out, only where there are any', async () => {
  const note = () => screen.queryByText(/low or uneven cadence: 2/)
  const { rerender } = render(panel())
  await screen.findByRole('table')
  expect(note()).toBeNull()
  vi.mocked(commands.analyzePlayer).mockResolvedValue(
    answer([row({ rejectedSeconds: 1 })], { rejectedPeriods: [2] })
  )
  rerender(panel('10'))
  await waitFor(() => expect(note()).toBeVisible())
})
it('goes back to the whole match with a notice, and narrows only when asked', async () => {
  const filter = useUIStore.getState().timelineFilters[mockProject.id]!
  const choose = (codes: typeof filter.codes) =>
    act(() =>
      useUIStore
        .getState()
        .setTimelineFilter(mockProject.id, { ...filter, codes })
    )
  render(panel())
  const box = screen.getByRole('checkbox')
  fireEvent.click(box)
  expect(box).toBeChecked()
  choose([])
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(screen.getByRole('status')).toHaveTextContent(/whole match again/)
  choose(filter.codes)
  expect(screen.getByRole('checkbox')).not.toBeChecked()
  expect(screen.queryByRole('status')).toBeNull()
})
it('keeps the range and the confirmed units for the next player, not the next dataset', async () => {
  vi.mocked(commands.analyzePlayer).mockImplementation(async (_, r) =>
    answer(
      r.scopes.map(() => row({})),
      { needsConfirmation: !r.confirmCsv }
    )
  )
  const { rerender } = render(panel())
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(await screen.findByText(/Confirm CSV/))
  await screen.findByRole('table')
  rerender(panel('10'))
  await screen.findByRole('table')
  expect(screen.getByRole('checkbox')).toBeChecked()
  act(() =>
    useTrackingStore.setState(s => ({
      providerAnalysis: { ...s.providerAnalysis! },
    }))
  )
  await screen.findByText(/Confirm CSV/)
  expect(screen.getByRole('checkbox')).not.toBeChecked()
})
it('drops an answer that arrives after the conditions changed', async () => {
  const pending: ((value: ReturnType<typeof answer>) => void)[] = []
  vi.mocked(commands.analyzePlayer).mockImplementation(
    () => new Promise(resolve => pending.push(resolve))
  )
  const { rerender } = render(panel())
  rerender(panel('10'))
  await waitFor(() => expect(pending).toHaveLength(2))
  await act(async () => pending[1]?.(answer([row({ metres: 20 })])))
  await act(async () => pending[0]?.(answer([row({ metres: 90 })])))
  expect(screen.getByText('120.0')).toBeVisible()
  expect(screen.queryByText('540.0')).toBeNull()
})
it('lists an effort at its video time, and the clips that made up a row', async () => {
  useTrackingStore.setState({ syncOffset: -10, driftRate: 0.5 })
  const effort = { startMs: 49_700, endMs: 50_400, speeds: null }
  const clip = { metres: 40, fastMetres: 12 }
  vi.mocked(commands.analyzePlayer).mockResolvedValue(
    answer([
      row({
        actions: [{ kind: 'DEC', ...effort, peakMs: 50_000, value: -4.1 }],
        clips: [{ ...clip, startMs: 50_000, endMs: 55_000 }],
      }),
    ])
  )
  render(panel())
  await screen.findByRole('table')
  // Data 50 s is video (50 + 10) / 0.5 = 120 s.
  fireEvent.click(within(cells()[0]![5]!).getByRole('button'))
  expect(
    screen.getByRole('button', { name: '2:00.0 −4.10 m/s², 0.70 s' })
  ).toBeVisible()
  fireEvent.click(within(cells()[0]![0]!).getByRole('button'))
  expect(
    screen.getByRole('button', {
      name: '2:00.0 5.0 s, 40.0 m, HSR + Sprint 12.0 m',
    })
  ).toBeVisible()
})
it('keeps the measures and the clips when the video has no clock', async () => {
  usePlaybackStore.setState({ frameIndex: null, fps: 0 })
  const clip = { startMs: 50_000, endMs: 55_000, metres: 40, fastMetres: 12 }
  vi.mocked(commands.analyzePlayer).mockResolvedValue(
    answer([row({ clips: [clip] })])
  )
  render(panel())
  fireEvent.click(await screen.findByRole('button', { name: 'All' }))
  // The data's own clock.
  expect(screen.getByRole('button', { name: /^0:50\.0 5\.0 s/ })).toBeVisible()
  // Annotations are on the video's clock, so they cannot limit the data.
  expect(screen.getByRole('checkbox')).toBeDisabled()
  expect(screen.getByRole('checkbox')).toHaveAccessibleDescription(/clock/)
})
it('reads in Arabic without a missing string', async () => {
  await act(() => i18n.changeLanguage('ar'))
  try {
    const { container } = render(panel())
    await screen.findByRole('table')
    expect(container).toHaveTextContent('الوقت الصالح')
    expect(container.innerHTML).not.toMatch(/analysis\.(player|metrics)\./)
    // Nothing in the view is tied to the left or the right.
    expect(container.innerHTML).not.toMatch(/[ "](text-(left|right)|[mp][lr]-)/)
  } finally {
    await act(() => i18n.changeLanguage('en'))
  }
})
