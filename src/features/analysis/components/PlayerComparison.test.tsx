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
  label: category,
  startFrame: 10 * seconds[0],
  endFrame: 10 * seconds[1],
})
const codes = (...names: string[]) =>
  names.map(name => ({ source: null, path: [name] }))

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const radio = (name: string) => screen.getByRole('radio', { name })
const option = (name: string | RegExp) => screen.findByRole('option', { name })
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
/** The list of players opens by itself the first time. */
const comparePlayer = async (user: User, name: string | RegExp) => {
  await user.click(radio('Compare players'))
  await user.click(await option(name))
  await waitFor(() => expect(second()).toHaveFocus())
}
/** On one of the sides, by what its button says. */
const chooseTime = async (user: User, side: RegExp, name: string) => {
  await user.click(button(side))
  await user.click(
    within(screen.getByRole('group', { name: 'Period' })).getByRole('button', {
      name,
    })
  )
}
const chooseOption = async (
  user: User,
  side: RegExp,
  name: string | RegExp
) => {
  await user.click(button(side))
  await user.click(await option(name))
}
const options = () =>
  screen
    .getAllByRole('option')
    .map(of => of.textContent.replace(/\s+/g, ' ').trim())
const matching = () =>
  screen.getByRole('checkbox', { name: 'Matching annotations only' })
const FIRST = /^Period/
const SECOND = /^Compared with/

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

    await user.click(radio('Total'))
    expect(line('Distance m')).toEqual(['4600.0', '3600.0', '−1000.0'])
    expect(line('HSR + Sprint m')).toEqual(['600.0', '540.0', '−60.0'])
    expect(line('Accelerations')).toEqual(['12', '10', '−2'])
    // Only the second player was asked about, once, and the unit asks nothing.
    expect(analyzed().slice(before)).toHaveLength(1)
    expect(askedOf(wu)).toEqual([[[0, 6000]]])

    // The unit stays for the single player.
    await user.click(radio('Single'))
    expect(radio('m')).toBeChecked()
    expect(screen.getByRole('combobox', { name: 'Player' })).toHaveDisplayValue(
      '7 Lin Yuan'
    )
  })

  it('have the better value of each measure in bold', async () => {
    const bold = () =>
      [...screen.getAllByRole('table')[0]!.querySelectorAll('strong')].map(
        of => of.textContent
      )
    const { user } = await openDialog()
    await comparePlayer(user, /Wu Chen/)
    await waitFor(() => expect(line('Valid time')?.[1]).toBe('30:00'))
    // Not the time, nor what is level. More accelerations, but in more time,
    // are not better either.
    expect(bold()).toEqual(['120.0', '18.0', '6'])
    await user.click(radio('Total'))
    expect(bold()).toEqual(['4600.0', '600.0', '6'])
    // Where one cannot be measured, neither is better.
    await chooseOption(user, SECOND, /Chen Fang/)
    await waitFor(() => expect(line('Distance m')?.[1]).toBe('900.0'))
    expect(bold()).toEqual(['4600.0', '600.0'])
  })

  it('are found by number or name, with the keyboard alone', async () => {
    const { user } = await openDialog()
    act(() => radio('Compare players').focus())
    await user.keyboard(' ')
    expect(await screen.findByPlaceholderText('Name or number')).toHaveFocus()
    await user.keyboard('7')
    // Both teams have a number 7.
    expect(options()).toEqual(['7 Lin Yuan', '7 Chen Fang'])
    expect(screen.getByRole('group', { name: 'Away (Blues)' })).toBeVisible()
    await user.keyboard('{ArrowDown}{Enter}')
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

  it('begin with a team-mate until another one is chosen', async () => {
    const { user } = await openDialog()
    await user.click(radio('Compare players'))
    expect(options()).toHaveLength(3)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(second()).toHaveFocus())
    expect(heads()?.[3]).toBe('Wu Chen − Lin Yuan')
    // Still to be answered the next time, but not after that.
    await user.click(radio('Single'))
    await comparePlayer(user, /Chen Fang/)
    await user.click(radio('Single'))
    await user.click(radio('Compare players'))
    expect(screen.queryByRole('option')).toBeNull()
    expect(heads()?.[3]).toBe('Chen Fang − Lin Yuan')
  })

  it('change places where one is chosen on the other side', async () => {
    const { user } = await openDialog()
    await comparePlayer(user, /Wu Chen/)
    await chooseOption(user, SECOND, /Lin Yuan/)
    await waitFor(() => expect(heads()?.[3]).toBe('Lin Yuan − Wu Chen'))
    await chooseOption(user, /^Player/, /Chen Fang/)
    await waitFor(() => expect(heads()?.[3]).toBe('Lin Yuan − Chen Fang'))
    // The first one is the single player.
    await user.click(radio('Single'))
    expect(screen.getByRole('combobox', { name: 'Player' })).toHaveDisplayValue(
      '7 Chen Fang'
    )
  })

  it('may be of any team, whatever the filter shows', async () => {
    setFilter({ team: 'home' })
    const { user } = await openDialog()
    await comparePlayer(user, /Chen Fang/)
    await waitFor(() =>
      expect(line('Distance m/min')).toEqual(['115.0', '90.0', '−25.0'])
    )
    // Nothing was measured, or nothing could be.
    expect(line('Accelerations')).toEqual(['12', '— Too short to detect', '—'])
    expect(filter()).toMatchObject({ team: 'home' })
  })

  it('share one period, which leaves the filter as it is', async () => {
    const { user } = await openDialog()
    await comparePlayer(user, /Wu Chen/)
    expect(button('Period: Full Match')).toBeVisible()
    await chooseTime(user, FIRST, 'Second half')
    await waitFor(() => expect(askedOf(wu)).toEqual([[[3000, 6000]]]))
    expect(askedOf(lin)).toEqual([[[3000, 6000]]])
    expect(filter()).toBeUndefined()
  })

  it('need another one, or say what stands in the way', async () => {
    useTrackingStore.setState({ trackedPlayers: [lin] })
    await openDialog()
    expect(radio('Compare players')).toBeDisabled()
    expect(radio('Compare players')).toHaveAccessibleDescription(
      'No other player to compare with here'
    )
    expect(radio('Compare periods')).toBeEnabled()
  })

  it('only name their period where there is no other', async () => {
    useTrackingStore.setState(s => ({
      providerAnalysis: { ...s.providerAnalysis!, periodStarts: [] },
    }))
    const { user } = await openDialog()
    await comparePlayer(user, /Wu Chen/)
    expect(screen.getByText('Full Match')).toBeVisible()
    expect(screen.queryByRole('button', { name: FIRST })).toBeNull()

    // Annotations that are gone again leave a way back to the full match.
    act(() =>
      useAnnotationStore.setState({
        annotations: [annotate('home', 'Build', [100, 200])],
      })
    )
    await chooseOption(user, FIRST, 'Build')
    act(() => useAnnotationStore.setState({ annotations: [] }))
    await chooseOption(user, FIRST, 'No restriction')
    expect(screen.getByText('Full Match')).toBeVisible()
    expect(screen.queryByRole('button', { name: FIRST })).toBeNull()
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
    await user.click(radio('Compare players'))
    expect(options().filter(of => of.includes('Same ID in two teams'))).toEqual(
      ['7 Chen Fang Same ID in two teams', '7 Chen Fang Same ID in two teams']
    )
    await user.keyboard('chen fang{Enter}{Escape}')
    expect(heads()?.[3]).toBe('Wu Chen − Lin Yuan')

    await user.click(radio('Single'))
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Player' }),
      screen.getAllByRole('option', { name: '7 Chen Fang' })[0]!
    )
    for (const name of ['Compare periods', 'Compare players']) {
      expect(radio(name)).toBeDisabled()
      expect(radio(name)).toHaveAccessibleDescription('Same ID in two teams')
    }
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
    // As the filter had it.
    expect(button('Period: Build')).toBeVisible()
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

    await chooseOption(user, SECOND, /Wu Chen/)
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
    await chooseOption(user, SECOND, /Chen Fang/)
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
    await chooseOption(user, SECOND, /Chen Fang/)
    await waitFor(() => expect(review()).toBeNull())
    await user.click(await screen.findByRole('button', { name: '40:00' }))
    expect(review()).toHaveTextContent('Lin Yuan')
    expect(review()).toHaveTextContent('0:01.0 5.0 s, 40.0 m')
    // The first player’s clips stay the same with any other one.
    await chooseOption(user, SECOND, /Wu Chen/)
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
    expect(radio('Single')).toBeChecked()
    await comparePlayer(user, /Wu Chen/)
    await user.keyboard('{Escape}')
    show(false)
    show(true)
    await user.click(await screen.findByRole('button', { name: 'Lin Yuan' }))
    expect(radio('Single')).toBeChecked()
  })
})

describe('one player', () => {
  it('is compared between the halves at once, which leaves the filter as it is', async () => {
    setFilter({ team: 'home' })
    const { user } = await openDialog()
    await user.click(radio('Compare periods'))
    await waitFor(() =>
      expect(askedOf(lin)).toEqual([[[0, 3000]], [[3000, 6000]]])
    )
    expect(heads()).toEqual([
      '',
      'First half',
      'Second half',
      'Second half − First half',
    ])
    expect(button('Player: 7 Lin Yuan')).toBeVisible()
    expect(screen.queryByRole('combobox', { name: 'Player' })).toBeNull()
    expect(filter()).toEqual({ ...NO_FILTER, team: 'home' })
    await user.click(radio('Single'))
    await waitFor(() => expect(askedOf(lin)).toEqual([[[0, 6000]]]))
  })

  it('is compared in any two periods, which change places rather than meet', async () => {
    const { user } = await openDialog()
    await user.click(radio('Compare periods'))
    await chooseTime(user, SECOND, 'Full Match')
    await waitFor(() => expect(second()).toHaveFocus())
    expect(heads()?.slice(1, 3)).toEqual(['First half', 'Full Match'])
    await chooseTime(user, FIRST, '75′ – 90′+')
    expect(heads()?.slice(1, 3)).toEqual(['75′ – 90′+', 'Full Match'])
    await chooseTime(user, SECOND, '75′ – 90′+')
    expect(heads()?.slice(1, 3)).toEqual(['Full Match', '75′ – 90′+'])
    // Also with the keyboard, from what is chosen.
    second().focus()
    await user.keyboard('{Enter}')
    expect(button('75′ – 90′+')).toHaveFocus()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(second()).toHaveFocus())
  })

  it('is compared from the filter’s own time with the full match', async () => {
    setFilter({ time: '0-15' })
    const { user } = await openDialog()
    await user.click(radio('Compare periods'))
    expect(heads()?.slice(1, 3)).toEqual(['0′ – 15′', 'Full Match'])
  })

  it('is compared by annotations, also after a sync', async () => {
    useAnnotationStore.setState({
      annotations: [
        annotate('home', 'Build', [100, 200]),
        annotate('home', 'Counter', [300, 310]),
        annotate('home', 'Counter', [3300, 3310]),
        // The other team’s are not the player’s, and a point takes no time.
        annotate('away', 'Press', [400, 410]),
        { ...annotate('home', 'Shot', [500, 501]), endFrame: null },
      ],
    })
    const { user } = await openDialog()
    await user.click(radio('Compare periods'))
    await user.click(button(FIRST))
    expect(options()).toEqual(['No restriction', 'Build', 'Counter'])
    await user.type(screen.getByRole('combobox'), 'bui')
    expect(options()).toEqual(['Build'])
    // Those of the whole match, whatever half was there.
    await user.keyboard('{Enter}')
    await chooseOption(user, SECOND, 'Counter')
    await waitFor(() =>
      expect(heads()?.slice(1)).toEqual(['Build', 'Counter', 'Counter − Build'])
    )
    const build = [[100, 200]]
    const counter = [
      [300, 310],
      [3300, 3310],
    ]
    // Both sides, then the phases of each.
    expect(askedOf(lin)).toEqual([build, counter, build, counter])
    act(() => useTrackingStore.setState({ syncOffset: 1 }))
    await waitFor(() => expect(askedOf(lin)?.[0]).toEqual([[101, 201]]))
    act(() => useTrackingStore.setState({ syncOffset: 0 }))

    // A time chosen for them too narrows them.
    await chooseTime(user, SECOND, 'Second half')
    expect(button('Compared with: Second half, Counter')).toBeVisible()
    await waitFor(() => expect(askedOf(lin)?.[1]).toEqual([[3300, 3310]]))
    await chooseOption(user, SECOND, 'No restriction')
    await waitFor(() => expect(askedOf(lin)?.[1]).toEqual([[3000, 6000]]))
    expect(filter()).toBeUndefined()
  })

  it('has annotations closed until asked to open them, as in the filter', async () => {
    const build = annotate('home', 'Build', [100, 200])
    useAnnotationStore.setState({
      annotations: [
        { ...build, label: 'Zone 3' },
        {
          ...build,
          id: 'b',
          label: 'Zone 14',
          startFrame: 5000,
          endFrame: 5100,
        },
        annotate('home', 'Counter', [300, 310]),
      ],
    })
    const { user } = await openDialog()
    await user.click(radio('Compare periods'))
    const closed = ['No restriction', 'Build', 'Counter']
    const opened = ['No restriction', 'Build', 'Zone 3', 'Zone 14', 'Counter']
    await user.click(button(FIRST))
    expect(options()).toEqual(closed)
    await user.click(document.querySelector('[data-expand]')!)
    expect(options()).toEqual(opened)
    await user.click(await option('Zone 14'))
    expect(button('Period: Build › Zone 14')).toBeVisible()
    await waitFor(() => expect(askedOf(lin)?.[0]).toEqual([[500, 510]]))

    // Closed again, with a mark on the code above the one chosen, from where
    // the arrows open and close it.
    await user.click(button(FIRST))
    expect(options()).toEqual(closed)
    expect(await option('Build')).toHaveAttribute('data-chosen', 'partial')
    await user.click(screen.getByRole('combobox'))
    await user.keyboard('{ArrowRight}')
    expect(options()).toEqual(opened)
    await user.keyboard('{ArrowLeft}')
    expect(options()).toEqual(closed)
    // A search looks below closed ones too.
    await user.keyboard('zone')
    expect(options()).toEqual(['Build › Zone 3', 'Build › Zone 14'])
    await user.keyboard('x')
    expect(screen.getByText('Nothing found')).toBeVisible()
  })

  it('keeps what the filter counts, where one annotation cannot say it', async () => {
    useAnnotationStore.setState({
      annotations: [
        annotate('home', 'Build', [100, 200]),
        annotate('home', 'Counter', [3300, 3310]),
        annotate('home', 'Press', [400, 410]),
      ],
    })
    setFilter({ codes: codes('Build', 'Counter') })
    const { user } = await openDialog()
    // Until it counts here it is not offered.
    await user.click(radio('Compare periods'))
    await user.click(button(FIRST))
    expect(options()).toEqual(['No restriction', 'Build', 'Counter', 'Press'])
    await user.keyboard('{Escape}')
    await user.click(radio('Single'))
    await user.click(matching())
    await user.click(radio('Compare periods'))
    await waitFor(() =>
      expect(askedOf(lin)?.slice(0, 2)).toEqual([[[100, 200]], [[3300, 3310]]])
    )
    expect(heads()?.slice(1, 3)).toEqual(['First half', 'Second half'])
    expect(button('Compared with: Second half, Build, Counter')).toBeVisible()
    await user.click(second())
    expect(options()[1]).toBe('Build, Counter')
  })

  it('is compared by annotations where the halves are unknown', async () => {
    useTrackingStore.setState(s => ({
      providerAnalysis: { ...s.providerAnalysis!, periodStarts: [] },
    }))
    const { user } = await openDialog()
    expect(radio('Compare periods')).toBeDisabled()
    expect(radio('Compare periods')).toHaveAccessibleDescription(
      'No halves or annotations to compare'
    )
    act(() =>
      useAnnotationStore.setState({
        annotations: [annotate('home', 'Build', [100, 200])],
      })
    )
    await user.click(radio('Compare periods'))
    await waitFor(() =>
      expect(heads()?.slice(1, 3)).toEqual(['Build', 'Full Match'])
    )
    await user.click(second())
    expect(screen.queryByRole('group', { name: 'Period' })).toBeNull()
  })

  it('is named above again once there is nothing left to compare', async () => {
    useTrackingStore.setState(s => ({
      providerAnalysis: { ...s.providerAnalysis!, periodStarts: [] },
    }))
    useAnnotationStore.setState({
      annotations: [annotate('home', 'Build', [100, 200])],
    })
    const { user } = await openDialog()
    const named = () => screen.queryByRole('combobox', { name: 'Player' })
    expect(named()).toHaveDisplayValue('7 Lin Yuan')
    await user.click(radio('Compare periods'))
    expect(named()).toBeNull()

    act(() => useAnnotationStore.setState({ annotations: [] }))
    expect(radio('Single')).toBeChecked()
    expect(named()).toHaveDisplayValue('7 Lin Yuan')
    // Another player starts alone, also when there is something again.
    await user.selectOptions(named()!, '2 Wu Chen')
    act(() =>
      useAnnotationStore.setState({
        annotations: [annotate('home', 'Build', [100, 200])],
      })
    )
    expect(radio('Single')).toBeChecked()
    expect(named()).toHaveDisplayValue('2 Wu Chen')
  })

  it('has no annotations to choose without the video’s clock', async () => {
    useAnnotationStore.setState({
      annotations: [annotate('home', 'Build', [100, 200])],
    })
    useTrackingStore.setState({ driftRate: 0 })
    const { user } = await openDialog()
    await user.click(radio('Compare periods'))
    await user.click(second())
    expect(button('Full Match')).toBeVisible()
    expect(screen.queryByRole('option')).toBeNull()
  })

  it('gives way to another one in the same periods', async () => {
    const { user } = await openDialog()
    await user.click(radio('Compare periods'))
    await chooseTime(user, SECOND, 'Full Match')
    await user.click(radio('Total'))
    await chooseOption(user, /^Player/, /Wu Chen/)
    await waitFor(() => expect(askedOf(wu)).toEqual([[[0, 3000]], [[0, 6000]]]))
    expect(heads()?.slice(1, 3)).toEqual(['First half', 'Full Match'])
    expect(radio('Total')).toBeChecked()
  })

  it('has the same periods again after a look at two players', async () => {
    const { user } = await openDialog()
    await user.click(radio('Compare periods'))
    await chooseTime(user, SECOND, 'Full Match')
    await comparePlayer(user, /Wu Chen/)
    expect(button('Period: Full Match')).toBeVisible()
    await user.click(radio('Compare periods'))
    expect(heads()?.slice(1, 3)).toEqual(['First half', 'Full Match'])
    expect(button('Player: 7 Lin Yuan')).toBeVisible()
  })
})
