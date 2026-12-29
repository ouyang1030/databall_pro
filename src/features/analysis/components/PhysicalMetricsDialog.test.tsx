import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockAnalysis, mockAnnotation, mockProject } from '@/test/mocks'
import {
  NO_FILTER,
  type TimelineFilter,
} from '@/features/timeline/utils/timelineFilter'
import { commands } from '@/lib/tauri-bindings'
import type {
  PlayerPassages,
  PlayerPhysicalMetrics,
  TeamSide,
  ZoneStretch,
} from '@/lib/bindings'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { PhysicalMetricsDialog } from './PhysicalMetricsDialog'

vi.mock('@/lib/tauri-bindings', () => import('@/lib/bindings'))
// jsdom lays nothing out for a chart to fill.
vi.mock('recharts', async () => {
  const { createContext, useContext } = await import('react')
  type Row = Record<string, unknown>
  const Data = createContext<Row[]>([])
  const Nothing = () => null
  const chart = (name: string) =>
    function Chart({ children }: { children: React.ReactNode }) {
      return <div data-testid={name}>{children}</div>
    }
  return {
    ResponsiveContainer: chart('container'),
    BarChart: ({
      data,
      onClick,
      children,
    }: {
      data: Row[]
      onClick: (state: { activeLabel: unknown }) => void
      children: React.ReactNode
    }) => (
      <div data-testid="bar-chart">
        <Data value={data}>{children}</Data>
        {data.map(({ key }) => (
          <i
            key={String(key)}
            title={`Column ${String(key)}`}
            onClick={() => onClick({ activeLabel: key })}
          />
        ))}
      </div>
    ),
    AreaChart: ({
      data,
      children,
    }: {
      data: Row[]
      children: React.ReactNode
    }) => (
      <div data-testid="area-chart">
        <Data value={data}>{children}</Data>
      </div>
    ),
    Bar: ({ name }: { name: string }) => <p>{name}</p>,
    Area: ({ dataKey }: { dataKey: string }) => (
      <i data-testid="area">{dataKey}</i>
    ),
    ReferenceArea: ({ x1 }: { x1: string }) => <i data-testid="mark">{x1}</i>,
    ReferenceLine: Nothing,
    XAxis: ({ tick }: { tick: unknown }) => {
      const data = useContext(Data)
      return typeof tick === 'function' ? (
        <svg>
          {data.map(({ key }) => (
            <g key={String(key)}>
              {tick({ x: 0, y: 0, payload: { value: key } })}
            </g>
          ))}
        </svg>
      ) : null
    },
    YAxis: ({ unit }: { unit: string }) => <i data-testid="unit">{unit}</i>,
    CartesianGrid: Nothing,
    // The first point of a player's areas.
    Tooltip: ({
      content,
    }: {
      content?: (props: {
        active: boolean
        payload: { payload: Row }[]
      }) => React.ReactNode
    }) => {
      const payload = useContext(Data)[0]
      return payload?.metres
        ? content?.({ active: true, payload: [{ payload }] })
        : null
    },
    Legend: ({ wrapperStyle }: { wrapperStyle?: React.CSSProperties }) => (
      <div data-testid="legend" style={wrapperStyle} />
    ),
  }
})

const players = [
  { playerId: '1', teamId: '20', side: 'home', name: 'Ana', jersey: 10 },
  { playerId: '2', teamId: '10', side: 'away', name: 'Eve', jersey: 9 },
] as const

const row = (
  player: Pick<PlayerPhysicalMetrics, 'playerId' | 'teamId' | 'side'>,
  totalDistanceKm: number,
  more: Partial<PlayerPhysicalMetrics> = {}
): PlayerPhysicalMetrics => ({
  playerId: player.playerId,
  teamId: player.teamId,
  side: player.side,
  totalDistanceKm,
  walkDistanceKm: 4,
  jogDistanceKm: 3,
  runDistanceKm: 2,
  hsrDistanceKm: 0.9,
  sprintDistanceKm: 0.3,
  maxSpeed: 8.6,
  avgSpeed: 2,
  ...more,
})

const setFilter = (filter: Partial<TimelineFilter>) =>
  act(() =>
    useUIStore
      .getState()
      .setTimelineFilter(mockProject.id, { ...NO_FILTER, ...filter })
  )
const open = (onOpenChange = vi.fn()) => {
  render(<PhysicalMetricsDialog open onOpenChange={onOpenChange} />)
  return userEvent.setup()
}
/** The table row by row, without its header. */
const table = () =>
  within(screen.getByRole('table'))
    .getAllByRole('row')
    .slice(2)
    .map(line => [...line.children].map(cell => cell.textContent))
const names = () => table().map(([name]) => name)

beforeEach(() => {
  useProjectStore.setState({ currentProject: mockProject })
  usePlaybackStore.setState({ frameIndex: { fps: 25, count: 0, ptsMs: [] } })
  useTrackingStore.setState({
    hasData: true,
    syncOffset: 1,
    driftRate: 2,
    trackedPlayers: [...players],
    providerAnalysis: {
      ...mockAnalysis,
      teams: [
        { teamId: '20', side: 'Home', name: 'Reds' },
        { teamId: '10', side: 'Away', name: 'Blues' },
      ],
      players: [...players],
      periodStarts: [
        [1, 0],
        [2, 3600],
      ],
      periodEnds: [2700, 6300],
    },
  })
  vi.spyOn(commands, 'computePhysicalMetrics').mockResolvedValue({
    status: 'ok',
    data: [row(players[0], 9.8), row(players[1], 10.5, { maxSpeed: 7 })],
  })
  vi.spyOn(commands, 'computeTeamDistanceTimeline').mockResolvedValue({
    status: 'ok',
    data: [
      { teamId: '20', side: 'home', period: 1, minute: 0, distanceKm: 1 },
      { teamId: '10', side: 'away', period: 1, minute: 0, distanceKm: 1.25 },
    ],
  })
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

describe('the table of all players', () => {
  it('says what to do without tracking data', () => {
    useTrackingStore.setState({ hasData: false })
    open()
    expect(
      screen.getByText('Import tracking data to compute physical metrics.')
    ).toBeInTheDocument()
    expect(commands.computePhysicalMetrics).not.toHaveBeenCalled()
  })

  it('starts with the longest total distance, speeds in km/h', async () => {
    open()
    await screen.findByRole('table')
    expect(table()).toEqual([
      [
        'Eve',
        'Blues',
        ...['10.50', '4.00', '3.00', '2.00', '0.90', '0.30'],
        ...['25.2', '7.2'],
      ],
      [
        'Ana',
        'Reds',
        ...['9.80', '4.00', '3.00', '2.00', '0.90', '0.30'],
        ...['31.0', '7.2'],
      ],
    ])
    expect(commands.computePhysicalMetrics).toHaveBeenCalledWith(
      mockProject.id,
      null
    )
    const header = screen.getAllByRole('columnheader')
    for (const zone of ['0–7', '7–14', '14–20', '20–25', '>25'])
      expect(header.some(of => of.textContent?.includes(`${zone} km/h`))).toBe(
        true
      )
  })

  it('sorts by a column and back', async () => {
    const user = open()
    await screen.findByRole('table')
    const column = (name: string) => screen.getByTitle(`Sort by ${name}`)
    const total = column('Total')
    expect(total.closest('th')).toHaveAttribute('aria-sort', 'descending')
    await user.click(total)
    expect(names()).toEqual(['Ana', 'Eve'])
    expect(total.closest('th')).toHaveAttribute('aria-sort', 'ascending')
    // Another number starts with the most of it.
    await user.click(column('Sprint'))
    expect(column('Sprint').closest('th')).toHaveAttribute(
      'aria-sort',
      'descending'
    )
    await user.click(column('Team'))
    expect(names()).toEqual(['Eve', 'Ana'])
    expect(total.closest('th')).toHaveAttribute('aria-sort', 'none')
    await user.click(column('Player'))
    expect(names()).toEqual(['Ana', 'Eve'])
  })

  it('leaves out the team once one is chosen, and players of no team', async () => {
    vi.mocked(commands.computePhysicalMetrics).mockResolvedValue({
      status: 'ok',
      data: [
        row(players[0], 1),
        row({ playerId: '3', teamId: 'x', side: null }, 2),
      ],
    })
    open()
    await screen.findByRole('table')
    expect(names()).toEqual(['3', 'Ana'])
    setFilter({ team: 'home' })
    expect(names()).toEqual(['Ana'])
    expect(screen.queryByRole('columnheader', { name: /Team/ })).toBeNull()
    setFilter({ team: 'away' })
    expect(screen.getByText('No data matches the filter.')).toBeInTheDocument()
  })

  it('opens a player whose team only the tracking names', async () => {
    const player = { playerId: '1', teamId: 'Home', side: 'home' as const }
    useTrackingStore.setState({ trackedPlayers: [player] })
    vi.mocked(commands.computePhysicalMetrics).mockResolvedValue({
      status: 'ok',
      data: [row({ ...player, side: null }, 1)],
    })
    const user = open()
    await user.click(await screen.findByRole('button', { name: 'Ana' }))
    expect(screen.getByRole('combobox', { name: 'Player' })).toHaveDisplayValue(
      '10 Ana'
    )
  })

  it('drops an answer from before the last opening', async () => {
    let answer!: (value: {
      status: 'ok'
      data: PlayerPhysicalMetrics[]
    }) => void
    vi.mocked(commands.computePhysicalMetrics).mockImplementationOnce(
      () => new Promise(resolve => (answer = resolve))
    )
    const dialog = (isOpen: boolean) => (
      <PhysicalMetricsDialog open={isOpen} onOpenChange={vi.fn()} />
    )
    const { rerender } = render(dialog(true))
    rerender(dialog(false))
    rerender(dialog(true))
    await screen.findByRole('table')
    await act(async () => answer({ status: 'ok', data: [row(players[0], 99)] }))
    expect(names()).toEqual(['Eve', 'Ana'])
  })

  it('gives each team the merged time of its own annotations', async () => {
    const phase = (
      team: TeamSide,
      subcategory: string,
      startFrame: number,
      endFrame: number
    ) => ({
      ...mockAnnotation,
      id: `${team}${startFrame}`,
      coderId: 'FIFA',
      schemeVersion: 'FIFA-phase-v2',
      team,
      label: '',
      category: 'In Possession',
      subcategory,
      startFrame,
      endFrame,
    })
    useAnnotationStore.setState({
      annotations: [
        phase('home', 'BUILD UP', 25, 75),
        phase('home', 'PROGRESSION', 50, 100),
        phase('away', 'BUILD UP', 125, 150),
        { ...phase('away', 'BUILD UP', 25, 75), projectId: 'other' },
      ],
    })
    vi.mocked(commands.computePhysicalMetrics).mockImplementation(
      async (_, ranges) => ({
        status: 'ok',
        data: [
          row(players[0], ranges?.[0]?.[0] === 3000 ? 1 : 99),
          row(players[1], ranges?.[0]?.[0] === 11000 ? 2 : 99),
        ],
      })
    )
    const user = open()
    setFilter({ codes: [{ source: 'phase', path: ['In Possession'] }] })
    await screen.findByRole('table')
    // Until asked for, the annotations limit nothing and say so.
    expect(screen.getByTitle(/Does not affect/)).toHaveTextContent(
      'In Possession'
    )
    await user.click(
      screen.getByRole('checkbox', { name: 'Matching annotations only' })
    )
    await screen.findByText('1.00')
    expect(table().map(cells => cells[2])).toEqual(['2.00', '1.00'])
    expect(commands.computePhysicalMetrics).toHaveBeenCalledWith(
      mockProject.id,
      [[3000, 9000]]
    )
    expect(commands.computePhysicalMetrics).toHaveBeenCalledWith(
      mockProject.id,
      [[11000, 13000]]
    )
  })
})

describe('the other pages', () => {
  it('stacks the zones with their speeds', async () => {
    const user = open()
    await screen.findByRole('table')
    await user.click(screen.getByRole('radio', { name: 'Speed zones' }))
    expect(screen.getByTestId('bar-chart')).toHaveTextContent(
      'Walk 0–7 km/h' + 'Jog 7–14 km/h'
    )
    expect(screen.getByTestId('legend')).toHaveStyle({ paddingBottom: '16px' })
  })

  it('loads the distance difference when wanted, for both teams and all the match', async () => {
    const user = open()
    await screen.findByRole('table')
    expect(commands.computeTeamDistanceTimeline).not.toHaveBeenCalled()
    const page = screen.getByRole('radio', { name: 'Distance difference' })
    await user.click(page)
    // Over the match, and in every five minutes.
    expect(await screen.findAllByTestId('area-chart')).toHaveLength(2)
    expect(screen.getByText('1.25 km')).toBeInTheDocument()
    expect(screen.getByText('+0.25 km').parentElement).toHaveTextContent(
      'Blues +0.25 km'
    )
    expect(screen.getByText('Reds ran more')).toBeInTheDocument()
    setFilter({ team: 'home' })
    expect(screen.queryByTestId('area-chart')).toBeNull()
    // The page shown can be left, not come back to.
    await user.click(screen.getByRole('radio', { name: 'Players' }))
    expect(screen.getByRole('radio', { name: 'Speed zones' })).toBeEnabled()
    expect(page).toBeDisabled()
    expect(page).toHaveAccessibleDescription(
      'Only for both teams and the full match'
    )
    expect(commands.computeTeamDistanceTimeline).toHaveBeenCalledTimes(1)
  })

  it('reports that the distances failed', async () => {
    vi.mocked(commands.computeTeamDistanceTimeline).mockResolvedValue({
      status: 'error',
      error: { type: 'Database', message: 'Timeline unavailable' },
    })
    const user = open()
    await user.click(screen.getByRole('radio', { name: 'Distance difference' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Timeline unavailable'
    )
  })
})

describe('the most demanding passages', () => {
  /** Metres of 1, 3, 5 and 10 minutes, and those run fast. */
  const passages = (
    player: Pick<PlayerPhysicalMetrics, 'playerId' | 'teamId' | 'side'>,
    metres: (number | null)[],
    fastMetres: number[]
  ): PlayerPassages => ({
    playerId: player.playerId,
    teamId: player.teamId,
    side: player.side,
    lengths: [1, 3, 5, 10].map((minutes, i) => {
      const own = metres[i] ?? null
      const passage = (startMs: number) =>
        own === null
          ? null
          : { startMs, metres: own, fastMetres: fastMetres[i] ?? 0 }
      return { minutes, distance: passage(61000), fast: passage(601000) }
    }),
  })
  const load = () =>
    vi.spyOn(commands, 'computePeakPassages').mockResolvedValue({
      status: 'ok',
      data: [
        passages(players[0], [200, 480, 750, 1400], [60, 90, 120, 180]),
        passages(players[1], [210, 450, null, null], [0, 0]),
      ],
    })
  const show = async () => {
    const user = open()
    await user.click(
      screen.getByRole('radio', { name: 'Most demanding passages' })
    )
    return user
  }

  /** Whose passages are open, and of which measure. */
  const reviewed = () =>
    screen.queryByText('Ana', { selector: 'bdi' })?.parentElement?.textContent

  it('are loaded when wanted, by the hardest minute, per minute', async () => {
    const loaded = load()
    const user = open()
    await screen.findByRole('table')
    expect(loaded).not.toHaveBeenCalled()
    await user.click(
      screen.getByRole('radio', { name: 'Most demanding passages' })
    )
    await screen.findByText('210.0')
    expect(loaded.mock.calls).toEqual([[mockProject.id, null]])
    const short = (n: number) => `— Not tracked for ${n} min without a break`
    expect(table()).toEqual([
      [
        'Eve',
        'Blues',
        ...['210.0', '150.0', short(5), short(10)],
        ...['0.0', '0.0', short(5), short(10)],
      ],
      [
        'Ana',
        'Reds',
        ...['200.0', '160.0', '150.0', '140.0'],
        ...['60.0', '30.0', '24.0', '18.0'],
      ],
    ])
    expect(
      screen.getAllByRole('columnheader').map(of => of.textContent)
    ).toEqual(expect.arrayContaining(['Distance (m/min)', '1 min', '10 min']))
  })

  it('sort by a column, with those that have none last', async () => {
    load()
    const user = await show()
    await screen.findByText('210.0')
    const column = screen.getByTitle('Sort by Distance, 10 min')
    await user.click(column)
    expect(names()).toEqual(['Ana', 'Eve'])
    await user.click(column)
    expect(column.closest('th')).toHaveAttribute('aria-sort', 'ascending')
    expect(names()).toEqual(['Ana', 'Eve'])
    await user.click(screen.getByTitle('Sort by HSR + Sprint, 1 min'))
    expect(names()).toEqual(['Ana', 'Eve'])
    // The order stays when the view is left.
    await user.click(screen.getByRole('radio', { name: 'Players' }))
    await user.click(
      screen.getByRole('radio', { name: 'Most demanding passages' })
    )
    expect(
      screen.getByTitle('Sort by HSR + Sprint, 1 min').closest('th')
    ).toHaveAttribute('aria-sort', 'descending')
  })

  it('open at their time of the video, beside those of other lengths', async () => {
    load()
    const user = await show()
    await user.click(await screen.findByRole('button', { name: '160.0' }))
    expect(reviewed()).toBe('Ana, Distance')
    // The data's 1:01 is the video's 0:30, at twice its speed.
    const moments = () =>
      screen
        .getAllByRole('button', { name: /HSR \+ Sprint \u2068\d/ })
        // Without the marks that keep Arabic and Latin apart.
        .map(of => of.textContent?.replace(/[\u2068\u2069]/g, ''))
    expect(moments()).toEqual([
      '0:30.0 1 min, 200.0 m, HSR + Sprint 60.0 m ',
      '0:30.0 3 min, 480.0 m, HSR + Sprint 90.0 m ',
      '0:30.0 5 min, 750.0 m, HSR + Sprint 120.0 m ',
      '0:30.0 10 min, 1400.0 m, HSR + Sprint 180.0 m ',
    ])
    expect(screen.getByRole('button', { current: true })).toHaveTextContent(
      '480.0 m'
    )
    // The list and the table show the same one.
    await user.click(screen.getByText(/750\.0 m/))
    expect(
      screen.getAllByRole('button', { pressed: true }).map(of => of.textContent)
    ).toEqual(['150.0'])

    // Fast running has a time of its own.
    await user.click(screen.getByRole('button', { name: '30.0' }))
    expect(reviewed()).toBe('Ana, HSR + Sprint')
    expect(moments()[1]).toMatch(/^5:00\.0 3 min/)
    // Without any there is nothing to open.
    for (const none of screen.getAllByRole('button', { name: '0.0' }))
      expect(none).toBeDisabled()
  })

  it('show their time and distances without a video', async () => {
    useProjectStore.setState({
      currentProject: { ...mockProject, videoPath: '' },
    })
    useTrackingStore.setState({ driftRate: 0 })
    load()
    const user = await show()
    await user.click(await screen.findByRole('button', { name: '200.0' }))
    // On the data's clock, since there is no other.
    expect(screen.getAllByText('1:01.0')).toHaveLength(4)
    expect(document.querySelector('video')).toBeNull()
  })

  it('follow the team and the time, and close what was open', async () => {
    const loaded = load()
    const user = await show()
    await user.click(await screen.findByRole('button', { name: '200.0' }))
    setFilter({ team: 'home' })
    expect(names()).toEqual(['Ana'])
    expect(reviewed()).toBeUndefined()
    expect(loaded).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: '200.0' }))
    setFilter({ time: 'fh' })
    await screen.findByRole('table')
    expect(reviewed()).toBeUndefined()
    expect(loaded).toHaveBeenLastCalledWith(mockProject.id, [0, 3600000])
  })

  it('drop an answer to an earlier question', async () => {
    let answer!: (value: { status: 'ok'; data: PlayerPassages[] }) => void
    load().mockImplementationOnce(
      () => new Promise(resolve => (answer = resolve))
    )
    await show()
    setFilter({ time: 'sh' })
    await screen.findByText('210.0')
    await act(async () =>
      answer({ status: 'ok', data: [passages(players[0], [99], [])] })
    )
    expect(names()).toEqual(['Eve', 'Ana'])
  })

  it('need continuous time, and say so', async () => {
    const loaded = load()
    const user = await show()
    await screen.findByText('210.0')
    setFilter({ codes: [{ source: null, path: ['Build up'] }] })
    const annotated = screen.getByRole('checkbox', {
      name: 'Matching annotations only',
    })
    await user.click(annotated)
    const reason = 'Only for continuous match time, not for annotations'
    expect(screen.getByText(reason)).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()
    await user.click(screen.getByRole('radio', { name: 'Speed zones' }))
    const page = screen.getByRole('radio', { name: 'Most demanding passages' })
    expect(page).toBeDisabled()
    expect(page).toHaveAccessibleDescription(reason)
    expect(loaded).toHaveBeenCalledTimes(1)
  })

  it('report that they failed', async () => {
    load().mockResolvedValue({
      status: 'error',
      error: { type: 'Database', message: 'Passages unavailable' },
    })
    await show()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Passages unavailable'
    )
  })
})

describe('the speed zones of one player', () => {
  /** Metres in each ten seconds: walking 10, jogging 20, sprinting 2. */
  const stretch = (minutes: number): ZoneStretch => ({
    period: 1,
    startMs: 0,
    lengthMs: minutes * 60000,
    parts: Array.from({ length: minutes * 6 }, () => ({
      metres: [10, 20, 0, 0, 2],
      trackedMs: 10000,
    })),
  })
  const load = (minutes = 45) =>
    vi.spyOn(commands, 'computeZoneTimeline').mockResolvedValue({
      status: 'ok',
      data: [stretch(minutes)],
    })
  const show = async () => {
    const user = open()
    await user.click(screen.getByRole('radio', { name: 'Speed zones' }))
    await screen.findByTestId('bar-chart')
    return user
  }
  const ana = () => screen.getByRole('button', { name: 'Ana' })
  const areas = () => screen.queryByRole('region')

  it('open from the column, change with the player and close again', async () => {
    const loaded = load()
    const user = await show()
    expect(loaded).not.toHaveBeenCalled()
    expect(areas()).toBeNull()
    await user.click(screen.getByTitle('Column 20 1'))
    await screen.findByTestId('area-chart')
    expect(areas()).toHaveAccessibleName('Ana')
    expect(ana()).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('mark')).toHaveTextContent('20 1')
    expect(loaded.mock.calls).toEqual([[mockProject.id, '1', '20', null]])

    await user.click(screen.getByRole('button', { name: 'Eve' }))
    await screen.findByTestId('area-chart')
    expect(areas()).toHaveAccessibleName('Eve')
    expect(ana()).toHaveAttribute('aria-pressed', 'false')
    await user.click(screen.getByTitle('Column 10 2'))
    expect(areas()).toBeNull()
  })

  it('open from the name by keyboard', async () => {
    load()
    const user = await show()
    ana().focus()
    await user.keyboard('{Enter}')
    await screen.findByTestId('area-chart')
    await user.keyboard(' ')
    expect(areas()).toBeNull()
  })

  it('differ in the vertical axis only, and always read in both units', async () => {
    const loaded = load()
    const user = await show()
    await user.click(ana())
    await screen.findByTestId('area-chart')
    const drawn = () => screen.getAllByTestId('area').map(of => of.textContent)
    const unit = () => within(areas()!).getByTestId('unit').textContent
    const reading = () =>
      within(areas()!)
        .getAllByRole('row')
        .map(line => [...line.children].map(cell => cell.textContent))
    const numbers = [
      ['Total', '960 m'],
      ['Walk', '300 m', '31.3%'],
      ['Jog', '600 m', '62.5%'],
      ['Run', '0 m', '0.0%'],
      ['HSR', '0 m', '0.0%'],
      ['Sprint', '60 m', '6.3%'],
    ]
    expect(drawn()).toEqual([0, 1, 2, 3, 4].map(i => `metres[${i}]`))
    expect(unit()).toBe(' m')
    expect(screen.getByText('00:00 – 05:00')).toBeInTheDocument()
    expect(reading()).toEqual(numbers)

    await user.click(screen.getByRole('radio', { name: 'Relative share (%)' }))
    expect(drawn()).toEqual([0, 1, 2, 3, 4].map(i => `shares[${i}]`))
    expect(unit()).toBe('%')
    expect(reading()).toEqual(numbers)
    expect(loaded).toHaveBeenCalledTimes(1)
    // The next player is seen in the same unit.
    await user.click(screen.getByRole('button', { name: 'Eve' }))
    await screen.findByTestId('area-chart')
    expect(unit()).toBe('%')
  })

  it('stay for another time, and close with the player', async () => {
    const loaded = load()
    const user = await show()
    await user.click(ana())
    await screen.findByTestId('area-chart')
    setFilter({ time: 'sh' })
    await screen.findByTestId('area-chart')
    expect(areas()).toHaveAccessibleName('Ana')
    expect(loaded).toHaveBeenLastCalledWith(mockProject.id, '1', '20', [
      3600000,
      expect.any(Number),
    ])
    setFilter({ team: 'away' })
    await screen.findByTestId('bar-chart')
    expect(areas()).toBeNull()
    setFilter({})
    await screen.findByRole('button', { name: 'Ana' })
    expect(areas()).toBeNull()
  })

  it('ask for whole milliseconds, so that no ten seconds are missing', async () => {
    useTrackingStore.setState(({ providerAnalysis }) => ({
      providerAnalysis: {
        ...providerAnalysis!,
        // 4725.64 * 1000 is less than 4725640.
        periodStarts: [
          [1, 0],
          [2, 3825.64],
        ],
      },
    }))
    const loaded = load()
    const user = await show()
    setFilter({ time: '45-60' })
    await user.click(await screen.findByRole('button', { name: 'Ana' }))
    await screen.findByTestId('area-chart')
    expect(loaded).toHaveBeenLastCalledWith(
      mockProject.id,
      '1',
      '20',
      [3825640, 4725640]
    )
  })

  it('drop an answer about another player', async () => {
    let answer!: (value: { status: 'ok'; data: ZoneStretch[] }) => void
    load().mockImplementationOnce(
      () => new Promise(resolve => (answer = resolve))
    )
    const user = await show()
    await user.click(ana())
    expect(screen.getByText('Computing metrics...')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Eve' }))
    await screen.findByTestId('area-chart')
    await act(async () => answer({ status: 'ok', data: [] }))
    expect(areas()).toHaveAccessibleName('Eve')
    expect(screen.getByTestId('area-chart')).toBeInTheDocument()
  })

  it('say why there are none', async () => {
    const loaded = load(4)
    const user = await show()
    await user.click(ana())
    expect(
      await screen.findByText('Not tracked for 5 min without a break')
    ).toBeInTheDocument()
    expect(screen.queryByTestId('area-chart')).toBeNull()

    loaded.mockResolvedValue({
      status: 'error',
      error: { type: 'Database', message: 'Zones unavailable' },
    })
    await user.click(screen.getByRole('button', { name: 'Eve' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Zones unavailable'
    )
    expect(
      screen.queryByRole('radio', { name: 'Relative share (%)' })
    ).toBeNull()
  })

  it('need continuous time, and say so', async () => {
    const loaded = load()
    useAnnotationStore.setState({
      annotations: [
        { ...mockAnnotation, category: 'Build up', startFrame: 1, endFrame: 9 },
      ],
    })
    const user = await show()
    await user.click(ana())
    await screen.findByTestId('area-chart')
    setFilter({ codes: [{ source: null, path: ['Build up'] }] })
    await user.click(
      screen.getByRole('checkbox', { name: 'Matching annotations only' })
    )
    expect(
      await screen.findByText(
        'Only for continuous match time, not for annotations'
      )
    ).toBeInTheDocument()
    expect(screen.getByTestId('bar-chart')).toBeInTheDocument()
    expect(screen.queryByTestId('area-chart')).toBeNull()
    expect(loaded).toHaveBeenCalledTimes(1)
  })
})

describe('one player', () => {
  const analyze = () =>
    vi.spyOn(commands, 'analyzePlayer').mockResolvedValue({
      status: 'error',
      error: { type: 'Database', message: 'none' },
    })

  it('comes from the table and leads back to it as it was', async () => {
    analyze()
    const user = open()
    await screen.findByRole('table')
    await user.click(screen.getByTitle('Sort by Total'))
    const list = screen.getByRole('table').parentElement!
    list.scrollTop = 40
    fireEvent.scroll(list)
    await user.click(screen.getByRole('button', { name: 'Eve' }))
    await screen.findByRole('alert')
    expect(screen.queryByRole('table')).toBeNull()
    await user.click(screen.getByRole('button', { name: /Physical Metrics/ }))
    expect(names()).toEqual(['Ana', 'Eve'])
    expect(screen.getByRole('table').parentElement!.scrollTop).toBe(40)
  })

  it('leaves the table’s query until the table is shown again', async () => {
    useTrackingStore.setState({
      extent: { startTimestamp: 0, endTimestamp: 6300, frameCount: 157500 },
    })
    const analyzed = analyze()
    const user = open()
    const back = () =>
      user.click(screen.getByRole('button', { name: /Physical Metrics/ }))
    await user.click(await screen.findByRole('button', { name: 'Ana' }))
    await back()
    expect(names()).toEqual(['Eve', 'Ana'])
    expect(commands.computePhysicalMetrics).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: 'Ana' }))
    await screen.findByRole('alert')
    const asked = analyzed.mock.calls.length
    setFilter({ time: 'sh' })
    await vi.waitFor(() =>
      expect(analyzed.mock.calls.length).toBeGreaterThan(asked)
    )
    expect(commands.computePhysicalMetrics).toHaveBeenCalledTimes(1)
    await back()
    await screen.findByRole('table')
    expect(commands.computePhysicalMetrics).toHaveBeenCalledTimes(2)
    expect(commands.computePhysicalMetrics).toHaveBeenLastCalledWith(
      mockProject.id,
      [[3600000, expect.any(Number)]]
    )
  })

  it('offers the filter’s team, and the player shown', async () => {
    const analyzed = analyze()
    const user = open()
    await user.click(await screen.findByRole('button', { name: 'Ana' }))
    const picker = screen.getByRole('combobox', { name: 'Player' })
    const choices = () =>
      [...picker.querySelectorAll('option')].map(of => of.textContent)
    expect(choices()).toEqual(['10 Ana', '9 Eve'])
    await user.selectOptions(picker, '9 Eve')
    await vi.waitFor(() =>
      expect(analyzed.mock.calls.at(-1)?.[1].playerId).toBe('2')
    )
    setFilter({ team: 'away' })
    expect(choices()).toEqual(['9 Eve'])
    setFilter({ team: 'home' })
    expect(choices()).toEqual(['10 Ana', '9 Eve'])
    expect(picker).toHaveDisplayValue('9 Eve')
    // A dataset without this player leaves the summary, not an empty view.
    act(() => useTrackingStore.setState({ trackedPlayers: [] }))
    expect(screen.queryByRole('combobox', { name: 'Player' })).toBeNull()
  })
})
