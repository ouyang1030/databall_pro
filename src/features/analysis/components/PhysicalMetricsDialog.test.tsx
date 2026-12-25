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
import type { PlayerPhysicalMetrics, TeamSide } from '@/lib/bindings'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { PhysicalMetricsDialog } from './PhysicalMetricsDialog'

vi.mock('@/lib/tauri-bindings', () => import('@/lib/bindings'))
// jsdom lays nothing out for a chart to fill.
vi.mock('recharts', () => {
  const Nothing = () => null
  const chart = (name: string) =>
    function Chart({ children }: { children: React.ReactNode }) {
      return <div data-testid={name}>{children}</div>
    }
  return {
    ResponsiveContainer: chart('container'),
    BarChart: chart('bar-chart'),
    AreaChart: chart('area-chart'),
    Bar: ({ name }: { name: string }) => <p>{name}</p>,
    Area: Nothing,
    ReferenceLine: Nothing,
    XAxis: Nothing,
    YAxis: Nothing,
    CartesianGrid: Nothing,
    Tooltip: Nothing,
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
