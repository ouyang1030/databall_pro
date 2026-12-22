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
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore } from '@/shared/stores/uiStore'
import {
  NO_FILTER,
  type TimelineFilter,
} from '@/features/timeline/utils/timelineFilter'
import {
  mockAnalysis,
  mockAnnotation,
  mockEvent,
  mockProject,
} from '@/test/mocks'
import { commands } from '@/lib/tauri-bindings'
import i18n from '@/i18n/config'
import type {
  ProviderAnalysisData,
  ProviderAnalysisEvent,
  TeamSide,
} from '@/lib/bindings'
import { EventDistributionDialog } from './EventDistributionDialog'

vi.mock('@/lib/tauri-bindings', () => import('@/lib/bindings'))

const pass = (
  eventId: string,
  timestamp: number,
  playerId: string,
  more: Partial<ProviderAnalysisEvent> = {}
): ProviderAnalysisEvent => ({
  ...mockEvent,
  eventId,
  timestamp,
  playerId,
  frameId: 1,
  teamSide: playerId === '9' ? 'away' : 'home',
  outcome: true,
  x: 0,
  y: 0,
  end: [30, 0],
  displacement: [30, 0],
  ...more,
})

const data: ProviderAnalysisData = {
  ...mockAnalysis,
  teams: [
    { teamId: '20', side: 'Home', name: 'Reds' },
    { teamId: '10', side: 'Away', name: 'Blues' },
  ],
  players: [
    { playerId: '1', teamId: '20', side: 'home', name: 'Ana', jersey: 10 },
    { playerId: '2', teamId: '20', side: 'home', name: 'Bea', jersey: 8 },
    { playerId: '9', teamId: '10', side: 'away', name: 'Eve', jersey: 9 },
  ],
  periodStarts: [
    [1, 0],
    [2, 3600],
  ],
  periodEnds: [2700, 6300],
  events: [
    pass('a', 11, '1'),
    pass('b', 12, '1', { outcome: false }),
    pass('c', 31, '2', { outcome: true, offside: true }),
    pass('d', 32, '2', { outcome: false, end: null, displacement: null }),
    pass('e', 33, '2', { x: -30, end: [0, 0] }),
    pass('f', 12, '9'),
    { ...pass('g', 13, '1'), eventType: 'shot' },
    { ...pass('h', 14, '1'), eventType: 'tackle', x: null, y: null },
  ],
}

/** Data seconds to frames: 10 a second, the data 1 s ahead of the video. */
const clip = (team: TeamSide | null, start: number, end: number | null) => ({
  ...mockAnnotation,
  id: `${team}${start}`,
  team,
  category: 'Block',
  label: '',
  startFrame: (start - 1) * 10,
  endFrame: end === null ? null : (end - 1) * 10,
})

const setFilter = (filter: Partial<TimelineFilter>) =>
  act(() =>
    useUIStore
      .getState()
      .setTimelineFilter(mockProject.id, { ...NO_FILTER, ...filter })
  )
const block = { codes: [{ source: null, path: ['Block'] }] }

const open = (onOpenChange = vi.fn()) => {
  render(<EventDistributionDialog open onOpenChange={onOpenChange} />)
  return userEvent.setup()
}
const openPasses = async (onOpenChange = vi.fn()) => {
  const user = open(onOpenChange)
  await user.click(radio('Passes'))
  return user
}
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const radio = (name: string) => screen.getByRole('radio', { name })
/** Pins side A; the filter opens for side B. */
const compare = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(button('Compare'))
  expect(screen.getByRole('combobox', { name: 'Team' })).toBeVisible()
  await user.keyboard('{Escape}')
}
/** Chooses where an end of the pass lies. */
const place = async (
  user: ReturnType<typeof userEvent.setup>,
  end: 'From' | 'To',
  ...choices: string[]
) => {
  await user.click(button(new RegExp(`^${end}`)))
  for (const name of choices)
    await user.click(screen.queryByRole('checkbox', { name }) ?? button(name))
  await user.keyboard('{Escape}')
}
/** What a row of the table says, without its name. */
const cells = (name: string) =>
  within(screen.getByRole('rowheader', { name }).closest('tr') as HTMLElement)
    .getAllByRole('cell')
    .map(cell => cell.textContent)
const drawn = (map: HTMLElement) =>
  [...map.querySelectorAll('[data-pass]')]
    .map(mark => mark.getAttribute('data-pass'))
    .sort()
const maps = () => screen.getAllByRole('img', { name: /^Pass map/ }).map(drawn)
/** The clips to look at again, by name and kind. */
const listed = () =>
  [...document.querySelectorAll('button[aria-current]')].map(of =>
    of.textContent?.replace(/^\S+ /, '')
  )
const IDLE = /Does not affect this result/

beforeEach(() => {
  useProjectStore.setState({ currentProject: mockProject })
  usePlaybackStore.setState({
    frameIndex: { fps: 10, count: 0, ptsMs: [] },
    duration: 5000,
    totalFrames: 50000,
    isVideoLoaded: true,
  })
  useTrackingStore.setState({
    hasData: true,
    syncOffset: 1,
    driftRate: 1,
    providerAnalysis: data,
  })
  useAnnotationStore.setState({
    annotations: [
      clip('home', 10, 20),
      clip('away', 30, 40),
      clip('away', 50, null),
    ],
  })
  vi.spyOn(commands, 'getMediaUrl').mockResolvedValue({
    status: 'ok',
    data: 'http://localhost/video',
  })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
})
afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  useUIStore.setState({ timelineFilters: {} })
  useProjectStore.setState(useProjectStore.getInitialState())
  useTrackingStore.setState(useTrackingStore.getInitialState())
  useAnnotationStore.setState(useAnnotationStore.getInitialState())
  usePlaybackStore.setState(usePlaybackStore.getInitialState())
  await i18n.changeLanguage('en')
})

describe('the overview', () => {
  const dots = () => document.querySelectorAll('circle[data-event]').length

  it('shows both teams at first and follows the shared filter', () => {
    open()
    expect(dots()).toBe(7)
    expect(button('Pass 6')).toHaveAttribute('aria-pressed', 'true')
    expect(button('Dribble 0')).toBeInTheDocument()
    expect(screen.getByText('Without a position: 1')).toBeInTheDocument()
    setFilter({ team: 'away' })
    expect(dots()).toBe(1)
    expect(button('Pass 1')).toBeInTheDocument()
    expect(screen.queryByText(/^Without a position/)).toBeNull()
    setFilter({ team: 'away', time: 'sh' })
    expect(screen.getByText('No data matches the filter.')).toBeInTheDocument()
  })

  it('gives a team the time of its own annotations only once asked', async () => {
    const user = open()
    const annotated = { name: 'Matching annotations only' }
    expect(screen.queryByRole('checkbox', annotated)).toBeNull()
    setFilter({ ...block, team: 'home' })
    expect(dots()).toBe(6)
    // What does not apply says so, the team always does.
    expect(screen.getByTitle(IDLE)).toHaveTextContent('Block')
    await user.click(screen.getByRole('checkbox', annotated))
    expect(screen.queryByTitle(IDLE)).toBeNull()
    expect(dots()).toBe(3)
    await user.click(radio('Opponent 1'))
    expect(dots()).toBe(3)
    expect(listed()).toEqual(['Bea Pass', 'Bea Pass', 'Bea Pass'])
    expect(
      screen.getByText('Points or unfinished clips left out: 1')
    ).toBeInTheDocument()
    // Taking the last code away must not leave an empty map unexplained.
    setFilter({ team: 'home' })
    expect(dots()).toBe(6)
    expect(screen.getByRole('status')).toHaveTextContent(/whole match again/)
  })

  it('turns kinds off by their count, and keeps that through the passes', async () => {
    const user = open()
    await user.click(button('Pass 6'))
    expect(button('Pass 6')).toHaveAttribute('aria-pressed', 'false')
    expect(dots()).toBe(1)
    expect(listed()).toEqual(['Ana Shot', 'Ana Tackle'])
    await user.click(radio('Passes'))
    await user.click(radio('All events'))
    expect(dots()).toBe(1)
  })

  it('plays any kind of event from the map and from the list', async () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockResolvedValue(undefined)
    const user = open()
    const video = await screen.findByLabelText<HTMLVideoElement>(
      'Video review',
      { selector: 'video' }
    )
    Object.defineProperties(video, {
      readyState: { value: 1 },
      duration: { value: 5000 },
    })
    fireEvent.loadedMetadata(video)
    fireEvent.click(document.querySelector('[data-event="g"]')!)
    expect(video.currentTime).toBe(9)
    expect(button('00:13 Ana Shot')).toHaveAttribute('aria-current', 'true')
    // One without a position is in the list alone.
    await user.click(button('00:14 Ana Tackle'))
    expect(video.currentTime).toBe(10)
    expect(play).toHaveBeenCalledTimes(2)
  })
})

describe('the passes', () => {
  it('counts offside as failed and keeps the unknown out of the rate', async () => {
    useTrackingStore.setState({
      providerAnalysis: {
        ...data,
        events: [...data.events, pass('i', 60, '1', { outcome: null })],
      },
    })
    await openPasses()
    setFilter({ team: 'home' })
    expect(cells('Passes')).toEqual(['6'])
    expect(cells('Completed')).toEqual(['2'])
    expect(cells('Failed')).toEqual(['3'])
    expect(cells('Unknown')).toEqual(['1'])
    expect(cells('Completion')).toEqual(['2/5 (40.0%)'])
    expect(cells('Mean length')).toEqual(['30.0 m (5)'])
    expect(cells('Time covered')).toEqual(['90:00'])
    // Too few to rely on.
    expect(screen.getByTitle(/^Fewer than 10 known/)).toHaveTextContent('2/5')
  })

  it('keeps the counts while one result narrows the map, the list and the review', async () => {
    const user = await openPasses()
    setFilter({ team: 'home' })
    await user.click(button('Failed 3'))
    expect(maps()).toEqual([['b', 'c', 'd']])
    expect(listed()).toEqual(['Ana Failed', 'Bea Offside', 'Bea Failed'])
    expect(cells('Completion')).toEqual(['2/5 (40.0%)'])
    await user.click(button('Failed 3'))
    expect(listed()).toHaveLength(5)
    await user.click(radio('Ends'))
    expect(maps()).toEqual([['a', 'b', 'c', 'e']])
    expect(screen.getByText('Without a position: 1')).toBeInTheDocument()
    // No end is asked for, so none is missed.
    expect(screen.queryByText(/^Left out without an end/)).toBeNull()
  })

  it('answers where passes come from and go, by shortcut, zone and numbers', async () => {
    const user = await openPasses()
    setFilter({ team: 'home' })
    await user.click(button('Into the attacking third'))
    expect(maps()).toEqual([['a', 'b', 'c']])
    expect(button(/^To/)).toHaveTextContent('Attacking third')
    expect(
      screen.getByText(/Completed 0, Failed 1, Unknown 0/)
    ).toBeInTheDocument()
    // None of these passes is unknown.
    expect(screen.queryByRole('rowheader', { name: 'Unknown' })).toBeNull()
    // The same button again takes it back.
    await user.click(button('Into the attacking third'))
    expect(button(/^To/)).toHaveTextContent('Anywhere')

    await place(user, 'From', 'Defensive third')
    expect(maps()).toEqual([['e']])
    await place(user, 'From', 'Outside')
    expect(maps()).toEqual([['a', 'b', 'c', 'd']])
    expect(button(/^From/)).toHaveTextContent('Outside Defensive third')
    await place(user, 'From', 'Anywhere')

    await user.click(button(/^To/))
    for (const [corner, value] of [
      ['x1', '10'],
      ['y1', '10'],
      ['x2', '-10'],
      ['y2', '-10'],
    ] as const)
      await user.type(screen.getByLabelText(`To ${corner}`), value)
    await user.click(button('Apply'))
    await user.keyboard('{Escape}')
    expect(maps()).toEqual([['e']])
  })

  it('draws an area with the pointer', async () => {
    const user = await openPasses()
    await user.click(button(/^From/))
    await user.click(button('Draw'))
    expect(button(/^From/)).toHaveTextContent('Draw…')
    const map = screen.getByRole('img', { name: /^Pass map/ })
    map.setPointerCapture = vi.fn()
    // One pixel a metre.
    vi.spyOn(map, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 114, 76)
    )
    fireEvent.pointerDown(map, { clientX: 17, clientY: 28, pointerId: 1 })
    fireEvent.pointerMove(map, { clientX: 30, clientY: 40, pointerId: 1 })
    fireEvent.pointerUp(map, { clientX: 37, clientY: 48, pointerId: 1 })
    expect(maps()).toEqual([['e']])
    expect(button(/^From/)).not.toHaveTextContent('Draw')
    await user.click(button(/^From/))
    expect(screen.getByLabelText('From x1')).toHaveValue(-40)
  })

  it('compares fixed conditions with the live filter and moves both to one passer', async () => {
    const user = await openPasses()
    setFilter({ ...block, team: 'home' })
    await user.click(
      screen.getByRole('checkbox', { name: 'Matching annotations only' })
    )
    await compare(user)
    await user.click(radio('Opponent 1'))
    expect(maps()).toEqual([
      ['a', 'b'],
      ['c', 'd', 'e'],
    ])
    expect(cells('Passes')).toEqual(['2', '3', '+1'])
    expect(cells('Completion')).toEqual([
      '1/2 (50.0%)',
      '1/3 (33.3%)',
      '−16.7 pp',
    ])
    expect(cells('Time covered')).toEqual(['0:10', '0:10', '+0:00'])
    // A keeps its own conditions above those of B.
    expect(screen.getByText('Block, Own team')).toBeInTheDocument()

    await user.click(button('A Failed 1'))
    expect(listed()).toEqual(['Ana Failed'])

    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Passer' }),
      screen.getByRole('option', { name: /Bea/ })
    )
    expect(cells('Passes')).toEqual(['0', '3', '+3'])
    expect(cells('Completion')).toEqual(['—', '1/3 (33.3%)', '—'])

    // B asks about the other team, for which this player does not play.
    setFilter({ ...block, team: 'away' })
    expect(screen.getByRole('combobox', { name: 'Passer' })).toHaveValue('2')
    expect(screen.getByText('Not in the chosen team')).toBeInTheDocument()
    expect(cells('Passes')).toEqual(['0', '0', '0'])

    await user.click(button('Replace with B'))
    expect(screen.getAllByText('Not in the chosen team')).toHaveLength(2)
    await user.keyboard('{Escape}')
    await user.click(button('End comparison'))
    expect(maps()).toHaveLength(1)
    expect(button('Compare')).toBeInTheDocument()
  })

  it('keeps the comparison while all events are shown', async () => {
    const user = await openPasses()
    await compare(user)
    setFilter({ team: 'home' })
    await user.click(radio('All events'))
    expect(screen.queryByRole('button', { name: 'End comparison' })).toBeNull()
    await user.click(radio('Passes'))
    expect(cells('Passes')).toEqual(['6', '5', `−1`])
  })

  it('says how many passes both sides hold', async () => {
    const user = await openPasses()
    await compare(user)
    setFilter({ team: 'home' })
    expect(cells('Passes')).toEqual(['6', '5', `−1`])
    expect(screen.getByText('Passes in both A and B: 5')).toBeInTheDocument()
    expect(cells('Time covered')).toEqual(['90:00', '90:00', '+0:00'])
    expect(cells('Passes per minute')).toEqual(['0.07', '0.06', '−0.01'])
  })

  it('starts anew with another dataset', async () => {
    const user = await openPasses()
    await compare(user)
    act(() =>
      useTrackingStore.setState({ providerAnalysis: { ...data, events: [] } })
    )
    // Unavailable, and saying why.
    expect(radio('Passes')).toBeDisabled()
    expect(radio('Passes')).toHaveAccessibleDescription(/no passes/i)
  })
})

describe('the review', () => {
  it('follows the list, the map and the table, and stays inside the period', async () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockResolvedValue(undefined)
    useTrackingStore.setState({
      providerAnalysis: {
        ...data,
        events: [
          pass('late', 2699, '1', { outcome: false }),
          pass('early', 3601, '1', { periodId: 2 }),
          pass('gone', 6200, '1', { periodId: 2 }),
        ],
      },
    })
    const close = vi.fn()
    const user = await openPasses(close)
    const video = await screen.findByLabelText<HTMLVideoElement>(
      'Video review',
      { selector: 'video' }
    )
    Object.defineProperties(video, {
      readyState: { value: 1 },
      duration: { value: 5000 },
      paused: { value: false },
    })
    fireEvent.loadedMetadata(video)
    // 3 s before 2698 of the video, and no further than the half.
    expect(video.currentTime).toBe(2695)
    video.currentTime = 2699
    fireEvent.timeUpdate(video)
    expect(play).not.toHaveBeenCalled()

    fireEvent.click(document.querySelector('[data-pass="early"]')!)
    expect(video.currentTime).toBe(3599)
    expect(play).toHaveBeenCalledOnce()
    expect(button(/^45:01/)).toHaveAttribute('aria-current', 'true')
    expect(screen.getByText('Not covered by the video: 1')).toBeInTheDocument()

    await user.click(button(/^88:20/))
    expect(
      screen.getByText('No matching video is available.')
    ).toBeInTheDocument()

    await user.click(button('Failed 1'))
    expect(button(/^44:59/)).toHaveAttribute('aria-current', 'true')
    await user.click(button('Go to timeline'))
    expect(usePlaybackStore.getState().seekTrigger?.frame).toBe(26980)
    expect(close).toHaveBeenCalledWith(false)
  })

  it('keeps the list and the counts without a video clock', async () => {
    usePlaybackStore.setState({ frameIndex: null, fps: 0 })
    await openPasses()
    expect(listed()).toHaveLength(6)
    expect(cells('Passes')).toEqual(['6'])
    expect(document.querySelector('video')).toBeNull()
  })
})

describe('data that says less', () => {
  it('shows receptions without a rate', async () => {
    useTrackingStore.setState({
      providerAnalysis: {
        ...data,
        passOutcomes: 'received',
        events: [
          pass('a', 11, '1'),
          pass('b', 12, '1', { outcome: null, end: null }),
        ],
      },
    })
    await openPasses()
    expect(cells('Received')).toEqual(['1'])
    expect(screen.queryByRole('rowheader', { name: 'Completion' })).toBeNull()
    expect(screen.queryByRole('rowheader', { name: 'Completed' })).toBeNull()
    expect(
      screen.getByText(/^This data records which passes were received/)
    ).toBeInTheDocument()
    fireEvent.click(button('Into the attacking third'))
    expect(
      screen.getByText(/Received 0, Failed 0, Unknown 1/)
    ).toBeInTheDocument()
  })

  it('offers only drawn start areas without ends and a direction', async () => {
    useTrackingStore.setState({
      providerAnalysis: {
        ...data,
        passOutcomes: 'missing',
        homeAttacksRight: false,
        events: [
          pass('a', 11, '1', { end: null, displacement: null, playerId: null }),
        ],
      },
    })
    await openPasses()
    expect(maps()).toEqual([['a']])
    expect(screen.queryByRole('radio', { name: 'Routes' })).toBeNull()
    expect(button(/^To/)).toBeDisabled()
    fireEvent.click(button(/^From/))
    expect(screen.getByText(/direction of attack/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /third$/ })).toBeNull()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.getByRole('combobox', { name: 'Passer' })).toBeDisabled()
    expect(button('00:11 Home (Reds) Unknown')).toBeInTheDocument()
    expect(cells('Failed')).toEqual(['—'])
    expect(cells('Unknown')).toEqual(['1'])
  })
})

it('reads in Arabic without a missing string', async () => {
  await i18n.changeLanguage('ar')
  open()
  fireEvent.click(radio('التمريرات'))
  fireEvent.click(button('مقارنة'))
  expect(document.body.textContent).not.toMatch(/analysis\.|\{\{/)
})
