import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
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
  PlayerAnalysisRequest,
  PlayerScope,
  TeamSide,
} from '@/lib/bindings'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { PhysicalMetricsDialog } from './PhysicalMetricsDialog'

vi.mock('@/lib/tauri-bindings', () => import('@/lib/bindings'))

const lin = { playerId: 'h7', teamId: 'home', side: 'home' as const }
const wu = { playerId: 'h2', teamId: 'home', side: 'home' as const }
const chen = { playerId: 'a7', teamId: 'away', side: 'away' as const }
const roster = [
  { ...lin, name: 'Lin Yuan', jersey: 7 },
  { ...wu, name: 'Wu Chen', jersey: 2 },
  { ...chen, name: 'Chen Fang', jersey: 7 },
]

const actions = (kind: string, n: number): PlayerScope['actions'] =>
  Array.from({ length: n }, (_, i) => ({
    kind,
    startMs: 60_000 * i + 9_000,
    endMs: 60_000 * i + 10_000,
    peakMs: 60_000 * i + 9_500,
    value: 4,
    speeds: null,
  }))
const scope = (values: Partial<PlayerScope>): PlayerScope => ({
  seconds: 0,
  rejectedSeconds: 0,
  metres: 0,
  fastMetres: 0,
  turnSeconds: 0,
  accelerationSeconds: 0,
  actions: [],
  clips: [],
  grid: [],
  regionSeconds: 0,
  eachRegionSeconds: [],
  outsideSeconds: 0,
  ...values,
})
const clip = (startMs: number) => ({
  startMs,
  endMs: startMs + 5_000,
  metres: 40,
  fastMetres: 12,
})
/** A substitute runs less than the starter, and more in a minute. */
const DATA: Record<string, PlayerScope> = {
  h7: scope({
    seconds: 2400,
    metres: 4600,
    fastMetres: 600,
    accelerationSeconds: 2300,
    turnSeconds: 2300,
    actions: [
      ...actions('ACC', 12),
      ...actions('DEC', 9),
      ...actions('COD', 5),
    ],
    clips: [clip(1_000)],
  }),
  h2: scope({
    seconds: 1800,
    metres: 3600,
    fastMetres: 540,
    accelerationSeconds: 1700,
    turnSeconds: 1700,
    actions: [
      ...actions('ACC', 10),
      ...actions('DEC', 9),
      ...actions('COD', 6),
    ],
    clips: [clip(2_000), clip(9_000)],
  }),
  a7: scope({ seconds: 600, metres: 900, clips: [clip(3_000)] }),
}
const ok = (request: PlayerAnalysisRequest, more = {}) => ({
  status: 'ok' as const,
  data: {
    datasetId: 'd',
    hz: 25,
    needsConfirmation: false,
    rejectedPeriods: [],
    // A range without time holds nothing.
    rows: request.scopes.map(ranges =>
      ranges?.length ? DATA[request.playerId]! : scope({})
    ),
    ...more,
  },
})

const analyzed = () => vi.mocked(commands.analyzePlayer).mock.calls
/** What was asked last about a player, in seconds. */
const askedOf = ({ playerId }: { playerId: string }) =>
  analyzed()
    .filter(([, request]) => request.playerId === playerId)
    .at(-1)?.[1]
    .scopes.map(ranges => ranges?.map(range => range.map(ms => ms / 1000)))
const filter = () => useUIStore.getState().timelineFilters[mockProject.id]
const setFilter = (next: Partial<TimelineFilter>) =>
  act(() =>
    useUIStore
      .getState()
      .setTimelineFilter(mockProject.id, { ...NO_FILTER, ...next })
  )
const annotate = (
  team: TeamSide | null,
  category: string,
  seconds: [number, number]
) => ({
  ...mockAnnotation,
  id: `${team} ${category} ${seconds[0]}`,
  projectId: mockProject.id,
  team,
  category,
  subcategory: null,
  startFrame: 10 * seconds[0],
  endFrame: 10 * seconds[1],
})
const codes = (...names: string[]) =>
  names.map(name => ({ source: null, path: [name] }))

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const item = (name: string | RegExp) => screen.findByRole('menuitem', { name })
const second = () => button(/^Compared with/)
/** The table by rows, its names first. Those of the phases follow it. */
const table = () =>
  within(screen.getAllByRole('table')[0]!)
    .getAllByRole('row')
    .map(row =>
      [...row.children].map(cell =>
        cell.textContent.replace(/\s+/g, ' ').trim()
      )
    )
const heads = () => table()[0]
const line = (name: string) =>
  table()
    .find(([first]) => first === name)
    ?.slice(1)

const openDialog = async (name = 'Lin Yuan') => {
  const onOpenChange = vi.fn()
  const { rerender } = render(
    <PhysicalMetricsDialog open onOpenChange={onOpenChange} />
  )
  // A dialog holds the rest of the page, which jsdom takes for all of it.
  const user = userEvent.setup({ pointerEventsCheck: 0 })
  await user.click(await screen.findByRole('button', { name }))
  await waitFor(() => expect(screen.queryByText(/^Computing/)).toBeNull())
  const show = (open: boolean) =>
    rerender(<PhysicalMetricsDialog open={open} onOpenChange={onOpenChange} />)
  return { user, show }
}
type User = Awaited<ReturnType<typeof openDialog>>['user']
const comparePlayer = async (user: User, name: string | RegExp) => {
  await user.click(button('Compare players'))
  await user.click(await screen.findByRole('option', { name }))
  await waitFor(() => expect(second()).toHaveFocus())
}
const comparePeriods = async (user: User, name: string | RegExp) => {
  await user.click(button('Compare periods'))
  await user.click(await item(name))
}
const chooseTime = (user: User, time: string) =>
  user.selectOptions(
    screen.getByRole('combobox', { name: 'Time Filter' }),
    time
  )
const options = () =>
  screen
    .getAllByRole('option')
    .map(of => of.textContent.replace(/\s+/g, ' ').trim())
const matching = () =>
  screen.getByRole('checkbox', { name: 'Matching annotations only' })
const HALVES = /^First half vs second half/
const CUSTOM = /^Another time or annotation/

beforeEach(() => {
  useProjectStore.setState({ currentProject: mockProject })
  usePlaybackStore.setState({ frameIndex: { fps: 10, count: 0, ptsMs: [] } })
  useTrackingStore.setState({
    hasData: true,
    syncOffset: 0,
    driftRate: 1,
    extent: { startTimestamp: 0, endTimestamp: 6000, frameCount: 60000 },
    trackedPlayers: [lin, wu, chen],
    providerAnalysis: {
      ...mockAnalysis,
      teams: [
        { teamId: 'home', side: 'Home', name: 'Reds' },
        { teamId: 'away', side: 'Away', name: 'Blues' },
      ],
      players: roster,
      periodStarts: [
        [1, 0],
        [2, 3000],
      ],
      periodEnds: [2700, 6000],
    },
  })
  vi.spyOn(commands, 'computePhysicalMetrics').mockResolvedValue({
    status: 'ok',
    data: [lin, wu, chen].map(player => ({
      ...player,
      totalDistanceKm: 1,
      walkDistanceKm: 1,
      jogDistanceKm: 0,
      runDistanceKm: 0,
      hsrDistanceKm: 0,
      sprintDistanceKm: 0,
      maxSpeed: 8,
      avgSpeed: 2,
    })),
  })
  vi.spyOn(commands, 'analyzePlayer').mockImplementation(async (_, request) =>
    ok(request)
  )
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

describe('two players', () => {
  it('stand side by side, measure by measure, the second minus the first', async () => {
    const { user } = await openDialog()
    const before = analyzed().length
    await comparePlayer(user, /Wu Chen/)
    await waitFor(() =>
      expect(line('Valid time')).toEqual(['40:00', '30:00', '−10:00'])
    )
    expect(heads()).toEqual([
      '',
      'Home (Reds) 7 Lin Yuan',
      'Home (Reds) 2 Wu Chen',
      'Wu Chen − Lin Yuan',
    ])
    expect(line('Distance m/min')).toEqual(['115.0', '120.0', '+5.0'])
    expect(line('HSR + Sprint m/min')).toEqual(['15.0', '18.0', '+3.0'])
    expect(line('Accelerations')).toEqual(['12', '10', '−2'])
    expect(line('Decelerations')).toEqual(['9', '9', '0'])
    expect(line('Changes of direction')).toEqual(['5', '6', '+1'])

    await user.click(screen.getByRole('radio', { name: 'Total' }))
    expect(line('Distance m')).toEqual(['4600.0', '3600.0', '−1000.0'])
    expect(line('HSR + Sprint m')).toEqual(['600.0', '540.0', '−60.0'])
    expect(line('Accelerations')).toEqual(['12', '10', '−2'])
    // Only the second player was asked about, once, and the unit asks nothing.
    expect(analyzed().slice(before)).toHaveLength(1)
    expect(askedOf(wu)).toEqual([[[0, 6000]]])

    // The unit stays for the single player.
    await user.click(button('End comparison'))
    expect(screen.getByRole('radio', { name: 'm' })).toBeChecked()
    expect(button('Compare players')).toHaveFocus()
    expect(screen.getByRole('combobox', { name: 'Player' })).toHaveDisplayValue(
      '7 Lin Yuan'
    )
  })

  it('are found by number or name, with the keyboard alone', async () => {
    const { user } = await openDialog()
    button('Compare players').focus()
    await user.keyboard('{Enter}')
    const search = await screen.findByPlaceholderText('Name or number')
    expect(search).toHaveFocus()
    await user.keyboard('7')
    // Both teams have a number 7, and one of them is shown already.
    expect(options()).toEqual(['7 Lin Yuan Current player', '7 Chen Fang'])
    expect(screen.getByRole('option', { name: /Lin Yuan/ })).toHaveAttribute(
      'aria-disabled',
      'true'
    )
    expect(screen.getByRole('group', { name: 'Away (Blues)' })).toBeVisible()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(second()).toHaveFocus())
    expect(heads()?.slice(1)).toEqual([
      'Home (Reds) 7 Lin Yuan',
      'Away (Blues) 7 Chen Fang',
      'Chen Fang − Lin Yuan',
    ])

    // Another second player leaves the first one, who is not asked for again.
    const ofLin = () =>
      analyzed().filter(([, request]) => request.playerId === 'h7').length
    const before = ofLin()
    await user.keyboard('{Enter}')
    await user.keyboard('wu')
    expect(options()).toEqual(['2 Wu Chen'])
    await user.keyboard('{Enter}')
    await waitFor(() => expect(heads()?.[3]).toBe('Wu Chen − Lin Yuan'))
    expect(ofLin()).toBe(before)
    expect(filter()).toBeUndefined()
  })

  it('leave all as it was when none is chosen', async () => {
    const { user } = await openDialog()
    const before = analyzed().length
    await user.click(button('Compare players'))
    await user.keyboard('wu{Escape}')
    await waitFor(() => expect(button('Compare players')).toHaveFocus())
    expect(screen.queryByRole('button', { name: 'End comparison' })).toBeNull()
    expect(analyzed()).toHaveLength(before)
    expect(filter()).toBeUndefined()
    // The search starts anew.
    await user.click(button('Compare players'))
    expect(options()).toHaveLength(3)
  })

  it('come from the project’s team until both are asked for', async () => {
    setFilter({ team: 'home' })
    const { user } = await openDialog()
    await user.click(button('Compare players'))
    expect(options()).toEqual([
      '2 Wu Chen',
      '7 Lin Yuan Current player',
      'Show both teams Also filters the Timeline',
    ])
    await user.keyboard('chen fang')
    expect(options()).toHaveLength(1)
    expect(filter()?.team).toBe('home')
    await user.click(screen.getByRole('option', { name: /Show both teams/ }))
    expect(filter()?.team).toBeUndefined()
    expect(options()).toEqual(['7 Chen Fang'])
  })

  it('need another one, or say what stands in the way', async () => {
    setFilter({ team: 'away' })
    const { user } = await openDialog('Chen Fang')
    await user.click(button('Compare players'))
    expect(
      screen.getByText('No other player to compare with here')
    ).toBeVisible()
    await user.click(screen.getByRole('option', { name: /Show both teams/ }))
    expect(screen.queryByText(/No other player/)).toBeNull()
  })

  it('are not told apart by an ID that both teams have', async () => {
    useTrackingStore.setState({
      trackedPlayers: [
        lin,
        wu,
        chen,
        { ...chen, teamId: 'home', side: 'home' },
      ],
    })
    const { user } = await openDialog()
    await user.click(button('Compare players'))
    expect(options().filter(of => of.includes('Same ID in two teams'))).toEqual(
      ['7 Chen Fang Same ID in two teams', '7 Chen Fang Same ID in two teams']
    )
    await user.keyboard('chen fang{Enter}{Escape}')
    expect(screen.queryByRole('button', { name: 'End comparison' })).toBeNull()

    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Player' }),
      screen.getAllByRole('option', { name: '7 Chen Fang' })[0]!
    )
    for (const name of ['Compare periods', 'Compare players'])
      expect(button(name)).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('Same ID in two teams')
  })

  it('are found at once also where the filter leaves out the one compared', async () => {
    const { user } = await openDialog()
    await comparePlayer(user, /Chen Fang/)
    setFilter({ team: 'home' })
    await user.click(second())
    await user.keyboard('{Enter}')
    await waitFor(() => expect(heads()?.[3]).toBe('Wu Chen − Lin Yuan'))
  })

  it('stay until the annotations chosen instead of them count', async () => {
    useAnnotationStore.setState({
      annotations: [annotate('home', 'Build', [100, 200])],
    })
    const { user } = await openDialog()
    await comparePlayer(user, /Wu Chen/)
    await comparePeriods(user, CUSTOM)
    setFilter({ codes: codes('Build') })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(button('Compare periods')).toHaveFocus())
    expect(heads()?.[3]).toBe('Wu Chen − Lin Yuan')
    expect(screen.getByText(/^Tick/)).toBeVisible()
    // Other conditions are not those that were chosen.
    setFilter({})
    expect(screen.queryByText(/^Tick/)).toBeNull()
    setFilter({ codes: codes('Build') })
    await user.click(matching())
    await waitFor(() =>
      expect(heads()?.slice(1)).toEqual([
        'Full Match',
        'Build',
        'Build − Full Match',
      ])
    )
    expect(screen.queryByText(/^Tick/)).toBeNull()
  })

  it('go by annotations themselves once another one is chosen', async () => {
    useAnnotationStore.setState({
      annotations: [annotate('home', 'Build', [100, 200])],
    })
    const { user } = await openDialog()
    await comparePlayer(user, /Chen Fang/)
    await comparePeriods(user, CUSTOM)
    setFilter({ codes: codes('Build') })
    await user.keyboard('{Escape}')
    await user.click(second())
    await user.click(await screen.findByRole('option', { name: /Wu Chen/ }))
    expect(screen.queryByText(/^Tick/)).toBeNull()
    await user.click(matching())
    await waitFor(() => expect(askedOf(wu)?.[0]).toEqual([[100, 200]]))
    expect(heads()?.[3]).toBe('Wu Chen − Lin Yuan')
  })

  it('stay, with the reason, where the filter leaves one out', async () => {
    const { user } = await openDialog()
    await comparePlayer(user, /Chen Fang/)
    setFilter({ team: 'home' })
    expect(await screen.findByText('Not in the chosen team')).toBeVisible()
    await waitFor(() =>
      expect(line('Distance m/min')).toEqual(['115.0', '—', '—'])
    )
    expect(heads()?.[2]).toContain('Chen Fang')
    setFilter({ team: 'away' })
    await waitFor(() =>
      expect(line('Distance m/min')).toEqual(['—', '90.0', '—'])
    )
    expect(heads()?.[1]).toContain('Lin Yuan')
    // Nothing was measured in the time of a side, or nothing could be.
    setFilter({})
    await waitFor(() =>
      expect(line('Accelerations')).toEqual([
        '12',
        '— Too short to detect',
        '—',
      ])
    )
    expect(line('Valid time')).toEqual(['40:00', '10:00', '−30:00'])
  })

  it('each have the annotated time of their own team', async () => {
    useAnnotationStore.setState({
      annotations: [
        annotate('home', 'Build', [100, 200]),
        annotate('away', 'Build', [300, 340]),
        annotate(null, 'Build', [500, 510]),
      ],
    })
    setFilter({ codes: codes('Build') })
    const { user } = await openDialog()
    await user.click(matching())
    await comparePlayer(user, /Chen Fang/)
    const note = 'Each player in the times annotated for their own team'
    expect(screen.getByText(note)).toBeVisible()
    const home = [
      [100, 200],
      [500, 510],
    ]
    const away = [
      [300, 340],
      [500, 510],
    ]
    // All the time, then its one phase.
    await waitFor(() => expect(askedOf(chen)).toEqual([away, away]))
    expect(askedOf(lin)).toEqual([home, home])
    // Each side has its own phases, never paired.
    await user.click(screen.getByText('Chen Fang: phases'))
    expect(
      within(screen.getByText('Chen Fang: phases').closest('details')!)
        .getAllByRole('rowheader')
        .map(of => of.textContent)
    ).toEqual(['Build'])

    await user.click(second())
    await user.click(await screen.findByRole('option', { name: /Wu Chen/ }))
    await waitFor(() => expect(askedOf(wu)).toEqual([home, home]))
    expect(screen.queryByText(note)).toBeNull()
  })

  it('keep the one that is there while the other loads or fails', async () => {
    type Answer = Awaited<ReturnType<typeof commands.analyzePlayer>>
    const pending: Record<string, (value: Answer) => void> = {}
    vi.mocked(commands.analyzePlayer).mockImplementation((_, request) =>
      request.playerId === 'h7'
        ? Promise.resolve(ok(request))
        : new Promise(resolve => {
            pending[request.playerId] = resolve
          })
    )
    const { user } = await openDialog()
    await comparePlayer(user, /Wu Chen/)
    expect(line('Valid time')).toEqual(['40:00', 'Computing metrics...', ''])
    await user.click(second())
    await user.click(await screen.findByRole('option', { name: /Chen Fang/ }))
    const request = (playerId: string) =>
      analyzed().find(([, of]) => of.playerId === playerId)![1]
    // The answer about the player chosen before comes too late.
    await act(async () => pending.h2?.(ok(request('h2'))))
    expect(line('Distance m/min')).toEqual(['115.0', '', ''])
    await act(async () =>
      pending.a7?.({
        status: 'error',
        error: { type: 'Database', message: 'query failed' },
      })
    )
    expect(screen.getByText('query failed')).toBeVisible()
    expect(line('Distance m/min')).toEqual(['115.0', '—', '—'])
  })

  it('wait for the units of a CSV, and are confirmed together', async () => {
    vi.mocked(commands.analyzePlayer).mockImplementation(async (_, request) =>
      ok(
        request,
        request.confirmCsv ? {} : { needsConfirmation: true, rows: [] }
      )
    )
    const { user } = await openDialog()
    await comparePlayer(user, /Wu Chen/)
    await waitFor(() => expect(line('Valid time')).toEqual(['—', '—', '—']))
    await user.click(button(/^Confirm CSV/))
    await waitFor(() =>
      expect(line('Distance m/min')).toEqual(['115.0', '120.0', '+5.0'])
    )
  })

  it('are never subtracted across two datasets', async () => {
    vi.mocked(commands.analyzePlayer).mockImplementation(async (_, request) =>
      ok(request, { datasetId: request.playerId })
    )
    const { user } = await openDialog()
    await comparePlayer(user, /Wu Chen/)
    await waitFor(() =>
      expect(line('Distance m/min')).toEqual(['115.0', '120.0', '—'])
    )
  })

  it('open the clips and the actions of the one asked for', async () => {
    const { user } = await openDialog()
    await comparePlayer(user, /Wu Chen/)
    await user.click(await screen.findByRole('button', { name: '10' }))
    const review = () => screen.queryByRole('region', { name: 'Video review' })
    expect(review()).toHaveTextContent('Wu Chen, Accelerations')
    expect(
      within(review()!).getAllByRole('button', { name: /m\/s²/ })
    ).toHaveLength(10)
    // Another player ends it.
    await user.click(second())
    await user.click(await screen.findByRole('option', { name: /Chen Fang/ }))
    await waitFor(() => expect(review()).toBeNull())
    await user.click(await screen.findByRole('button', { name: '40:00' }))
    expect(review()).toHaveTextContent('Lin Yuan')
    expect(review()).toHaveTextContent('0:01.0 5.0 s, 40.0 m')
    // The first player’s clips stay the same with any other one.
    await user.click(second())
    await user.click(await screen.findByRole('option', { name: /Wu Chen/ }))
    await waitFor(() => expect(heads()?.[2]).toContain('Wu Chen'))
    expect(review()).toHaveTextContent('Lin Yuan')
  })

  it('end with the dialog, and with the dataset', async () => {
    const { user, show } = await openDialog()
    await comparePlayer(user, /Wu Chen/)
    act(() =>
      useTrackingStore.setState(s => ({
        providerAnalysis: { ...s.providerAnalysis! },
      }))
    )
    expect(screen.queryByRole('button', { name: 'End comparison' })).toBeNull()
    await comparePlayer(user, /Wu Chen/)
    await user.keyboard('{Escape}')
    show(false)
    show(true)
    await user.click(await screen.findByRole('button', { name: 'Lin Yuan' }))
    expect(button('Compare players')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'End comparison' })).toBeNull()
  })
})

describe('one player', () => {
  it('is compared between the halves, which leaves the Timeline in the second', async () => {
    setFilter({ team: 'home', time: '0-15' })
    const { user } = await openDialog()
    await user.click(button('Compare periods'))
    expect(screen.getByRole('menu', { name: 'Compare periods' })).toBeVisible()
    // What it does to the Timeline is said before it is chosen.
    expect(await item(HALVES)).toHaveTextContent(
      'Sets the Timeline to the second half'
    )
    expect(filter()?.time).toBe('0-15')
    await user.click(await item(HALVES))
    await waitFor(() => expect(second()).toHaveFocus())
    expect(filter()).toMatchObject({ team: 'home', time: 'sh' })
    await waitFor(() =>
      expect(askedOf(lin)).toEqual([[[0, 3000]], [[3000, 6000]]])
    )
    expect(heads()).toEqual([
      '',
      'First half',
      'Second half',
      'Second half − First half',
    ])
    expect(screen.queryByRole('combobox', { name: 'Player' })).toBeNull()
    expect(screen.getByText('7 Lin Yuan')).toBeVisible()
    await user.click(button('End comparison'))
    expect(button('Compare periods')).toHaveFocus()
    expect(filter()?.time).toBe('sh')
  })

  it('goes back when no other time is chosen, and is compared with one that is', async () => {
    const { user } = await openDialog()
    await comparePeriods(user, CUSTOM)
    expect(
      screen.getByText('Choose another time or annotation')
    ).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(button('Compare periods')).toHaveFocus())
    expect(screen.queryByText(/^Choose another/)).toBeNull()

    await comparePeriods(user, CUSTOM)
    await chooseTime(user, 'sh')
    await chooseTime(user, 'all')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(button('Compare periods')).toHaveFocus())

    await comparePeriods(user, CUSTOM)
    await chooseTime(user, 'sh')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(second()).toHaveFocus())
    expect(heads()?.slice(1)).toEqual([
      'Full Match',
      'Second half',
      'Second half − Full Match',
    ])
  })

  it('needs a condition that makes a difference', async () => {
    useAnnotationStore.setState({
      annotations: [annotate('home', 'Build', [100, 200])],
    })
    const { user } = await openDialog()
    await comparePeriods(user, CUSTOM)
    setFilter({ codes: codes('Build') })
    await user.keyboard('{Escape}')
    // The result stays, and the row says what is missing.
    expect(screen.getByText(/^Tick “Matching annotations only”/)).toBeVisible()
    expect(screen.queryByRole('button', { name: /^Compared with/ })).toBeNull()
    expect(screen.getByRole('table')).toBeVisible()
    await user.click(matching())
    await waitFor(() =>
      expect(heads()?.slice(1)).toEqual([
        'Full Match',
        'Build',
        'Build − Full Match',
      ])
    )
    expect(screen.queryByText(/^Tick/)).toBeNull()
    // Back to the same again.
    await user.click(matching())
    expect(screen.getByText(/^Tick/)).toBeVisible()
    await user.click(button('End comparison'))
    expect(screen.queryByText(/^Tick/)).toBeNull()
  })

  it('changes the second time, or takes it for the first', async () => {
    const { user } = await openDialog()
    await comparePeriods(user, HALVES)
    await user.click(second())
    const change = await item(/^Change time or annotation/)
    expect(change).toHaveTextContent('Also filters the Timeline')
    expect(screen.queryByRole('menuitem', { name: HALVES })).toBeNull()
    await user.click(change)
    await chooseTime(user, '75-90')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(second()).toHaveFocus())
    expect(heads()?.slice(1, 3)).toEqual(['First half', '75′ – 90′+'])

    const baseline = async () => {
      await user.click(second())
      await user.click(await item(/^Use as baseline/))
    }
    // Without another one the first stays.
    await baseline()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(second()).toHaveFocus())
    expect(heads()?.slice(1, 3)).toEqual(['First half', '75′ – 90′+'])
    // The own team limits nothing, and so sets nothing apart.
    await baseline()
    setFilter({ team: 'home', time: '75-90' })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(second()).toHaveFocus())
    expect(heads()?.slice(1, 3)).toEqual(['First half', '75′ – 90′+'])
    expect(screen.queryByText(/^Choose another/)).toBeNull()
    await baseline()
    await chooseTime(user, 'fh')
    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(heads()?.slice(1, 3)).toEqual(['75′ – 90′+', 'First half'])
    )
  })

  it('is compared by annotations where the halves are unknown, also after a sync', async () => {
    useTrackingStore.setState(s => ({
      providerAnalysis: { ...s.providerAnalysis!, periodStarts: [] },
    }))
    useAnnotationStore.setState({
      annotations: [
        annotate('home', 'Build', [100, 200]),
        annotate('home', 'Counter', [300, 310]),
      ],
    })
    setFilter({ codes: codes('Build') })
    const { user } = await openDialog()
    await user.click(matching())
    await user.click(button('Compare periods'))
    const halves = await item(HALVES)
    expect(halves).toHaveAttribute('aria-disabled', 'true')
    expect(halves).toHaveTextContent('No reliable halves in the data')
    await user.click(halves)
    expect(filter()?.time).toBeUndefined()

    await user.click(await item(CUSTOM))
    // One annotation goes before the other comes; both count by their time.
    setFilter({})
    setFilter({ codes: codes('Counter') })
    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(heads()?.slice(1, 3)).toEqual(['Build', 'Counter'])
    )
    const [build, counter] = [[[100, 200]], [[300, 310]]]
    // Both sides, then the phases of each.
    expect(askedOf(lin)).toEqual([build, counter, build, counter])
    act(() => useTrackingStore.setState({ syncOffset: 1 }))
    await waitFor(() =>
      expect(askedOf(lin)?.slice(0, 2)).toEqual([[[101, 201]], [[301, 311]]])
    )
  })

  it('is asked for nothing that cannot be done without the video’s clock', async () => {
    useTrackingStore.setState({ driftRate: 0 })
    const { user } = await openDialog()
    await comparePeriods(user, CUSTOM)
    setFilter({ codes: codes('Build') })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(button('Compare periods')).toHaveFocus())
    expect(matching()).toBeDisabled()
    expect(screen.queryByText(/^Tick/)).toBeNull()
  })

  it('is offered the halves wherever they are not what it shows', async () => {
    useAnnotationStore.setState({
      annotations: [
        annotate('home', 'Build', [100, 200]),
        annotate('home', 'Counter', [3300, 3310]),
      ],
    })
    setFilter({ time: 'fh', codes: codes('Build') })
    const { user } = await openDialog()
    await user.click(matching())
    await comparePeriods(user, CUSTOM)
    setFilter({ time: 'sh', codes: codes('Counter') })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(second()).toHaveFocus())
    expect(heads()?.slice(1, 3)).toEqual([
      'First half, Build',
      'Second half, Counter',
    ])
    await user.click(second())
    await user.click(await item(HALVES))
    await waitFor(() =>
      expect(heads()?.slice(1, 3)).toEqual(['First half', 'Second half'])
    )
    await user.click(second())
    await item(/^Change time or annotation/)
    expect(screen.queryByRole('menuitem', { name: HALVES })).toBeNull()
  })

  it('stays the same one where the second side asks for the other team', async () => {
    const { user } = await openDialog()
    await comparePeriods(user, CUSTOM)
    setFilter({ team: 'away' })
    await user.keyboard('{Escape}')
    expect(await screen.findByText('Not in the chosen team')).toBeVisible()
    expect(heads()?.slice(1, 3)).toEqual(['Both teams', 'Away (Blues)'])
    await waitFor(() =>
      expect(line('Distance m/min')).toEqual(['115.0', '—', '—'])
    )
  })

  it('gives way to two players in its second time, and comes back', async () => {
    const { user } = await openDialog()
    await comparePeriods(user, HALVES)
    await user.click(button('Compare players'))
    expect(screen.getByText('For both players: Second half')).toBeVisible()
    // Until one is chosen the halves stay.
    await user.keyboard('{Escape}')
    await waitFor(() => expect(button('Compare players')).toHaveFocus())
    expect(heads()?.[1]).toBe('First half')
    await comparePlayer(user, /Wu Chen/)
    await waitFor(() => expect(askedOf(wu)).toEqual([[[3000, 6000]]]))
    expect(askedOf(lin)).toEqual([[[3000, 6000]]])
    await user.click(button('Compare periods'))
    await user.click(await item(HALVES))
    await waitFor(() => expect(heads()?.[1]).toBe('First half'))
    expect(askedOf(lin)).toEqual([[[0, 3000]], [[3000, 6000]]])
    expect(screen.getByText('7 Lin Yuan')).toBeVisible()
  })
})
