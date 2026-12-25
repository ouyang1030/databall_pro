import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { save } from '@tauri-apps/plugin-dialog'
import { writeFile } from '@tauri-apps/plugin-fs'
import { writeImage } from '@tauri-apps/plugin-clipboard-manager'
import { mockAnalysis, mockAnnotation, mockProject } from '@/test/mocks'
import {
  NO_FILTER,
  type TimelineFilter,
} from '@/features/timeline/utils/timelineFilter'
import { commands } from '@/lib/tauri-bindings'
import type { PlayerScope } from '@/lib/bindings'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { drawHeatmap } from '../utils/heatmapCanvas'
import { PlayerHeatmapDialog } from './PlayerHeatmapDialog'

vi.mock('@/lib/tauri-bindings', () => import('@/lib/bindings'))
vi.mock('../utils/heatmapCanvas', async original => ({
  ...(await original<object>()),
  drawHeatmap: vi.fn(),
}))
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn() }))
vi.mock('@tauri-apps/plugin-fs', () => ({ writeFile: vi.fn(), mkdir: vi.fn() }))
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeImage: vi.fn() }))
vi.mock('@tauri-apps/api/image', () => ({ Image: { fromBytes: vi.fn() } }))

const players = [
  { playerId: '2', teamId: '10', side: 'away', name: 'Eve', jersey: 9 },
  { playerId: '3', teamId: '20', side: 'home', name: 'Bea', jersey: 11 },
  { playerId: '1', teamId: '20', side: 'home', name: 'Ana', jersey: 10 },
] as const

const setFilter = (filter: Partial<TimelineFilter>) =>
  act(() =>
    useUIStore
      .getState()
      .setTimelineFilter(mockProject.id, { ...NO_FILTER, ...filter })
  )
const open = () => {
  render(<PlayerHeatmapDialog open onOpenChange={vi.fn()} />)
  return userEvent.setup()
}
const radio = (name: string | RegExp) => screen.getByRole('radio', { name })
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const listed = () =>
  within(screen.getByRole('radiogroup', { name: 'Player' }))
    .getAllByRole('radio')
    .map(of => of.closest('label')?.textContent)
/** What the map was last drawn with: the points, the side, the smoothing. */
const drawn = () => vi.mocked(drawHeatmap).mock.calls.at(-1)?.slice(1)

beforeEach(() => {
  useProjectStore.setState({ currentProject: mockProject })
  usePlaybackStore.setState({ frameIndex: { fps: 25, count: 0, ptsMs: [] } })
  useTrackingStore.setState({
    hasData: true,
    syncOffset: 1,
    driftRate: 2,
    extent: { startTimestamp: 0, endTimestamp: 5000, frameCount: 50000 },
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
    },
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    scale: vi.fn(),
    clearRect: vi.fn(),
    createImageData: (width: number, height: number) => ({
      data: new Uint8ClampedArray(4 * width * height),
    }),
    putImageData: vi.fn(),
    drawImage: vi.fn(),
  } as unknown as null)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(done =>
    done({
      arrayBuffer: async () => new ArrayBuffer(8),
    } as Blob)
  )
  vi.spyOn(commands, 'loadPlayerTrack').mockResolvedValue({
    status: 'ok',
    data: [3, 5, 7, 9, 12, 13].map(timestamp => ({ timestamp, x: 1, y: 2 })),
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.mocked(drawHeatmap).mockClear()
  useUIStore.setState({ timelineFilters: {} })
  useProjectStore.setState(useProjectStore.getInitialState())
  useTrackingStore.setState(useTrackingStore.getInitialState())
  useAnnotationStore.setState(useAnnotationStore.getInitialState())
  usePlaybackStore.setState(usePlaybackStore.getInitialState())
})

describe('the heatmap', () => {
  it('says what to do without tracking data', () => {
    useTrackingStore.setState({ hasData: false })
    open()
    expect(
      screen.getByText('Import tracking data to generate heatmaps.')
    ).toBeInTheDocument()
  })

  it('shows the first player at once, and the others by team and number', async () => {
    const user = open()
    expect(listed()).toEqual(['10Ana', '11Bea', '9Eve'])
    expect(radio(/Ana/)).toBeChecked()
    await waitFor(() => expect(drawn()?.[0]).toHaveLength(6))
    expect(commands.loadPlayerTrack).toHaveBeenCalledWith(
      mockProject.id,
      '20',
      '1'
    )
    act(() => radio(/Ana/).focus())
    await user.keyboard('{ArrowDown}')
    expect(radio(/Bea/)).toBeChecked()
    await waitFor(() =>
      expect(commands.loadPlayerTrack).toHaveBeenLastCalledWith(
        mockProject.id,
        '20',
        '3'
      )
    )
  })

  it('turns an away player to attack to the right', async () => {
    const user = open()
    await waitFor(() => expect(drawn()?.[0]).toHaveLength(6))
    expect(drawn()?.[0]).toContainEqual({ x: 1, y: 2 })
    await user.click(radio(/Eve/))
    await waitFor(() => expect(drawn()?.[1]).toBe('away'))
    await waitFor(() => expect(drawn()?.[0]).toContainEqual({ x: -1, y: -2 }))
  })

  it('follows the filter’s team, and its annotations team by team', async () => {
    const phase = (team: 'home' | 'away', start: number, end: number) => ({
      ...mockAnnotation,
      id: `${team}${start}`,
      team,
      category: 'Press',
      startFrame: start,
      endFrame: end,
    })
    useAnnotationStore.setState({
      annotations: [phase('home', 25, 75), phase('away', 125, 150)],
    })
    const user = open()
    setFilter({ codes: [{ source: null, path: ['Press'] }] })
    await user.click(
      screen.getByRole('checkbox', { name: 'Matching annotations only' })
    )
    // Home covers [3, 7). Both leave out the exact end.
    await waitFor(() => expect(drawn()?.[0]).toHaveLength(2))
    await user.click(radio(/Eve/))
    await waitFor(() => expect(drawn()?.[0]).toHaveLength(1))
    setFilter({ team: 'home' })
    expect(listed()).toEqual(['10Ana', '11Bea'])
    expect(radio(/Ana/)).toBeChecked()
  })

  it('smooths by the slider once it rests', async () => {
    open()
    await waitFor(() => expect(drawn()?.[2]).toBe(3))
    fireEvent.change(screen.getByRole('slider', { name: /Smoothing/ }), {
      target: { value: '10' },
    })
    expect(screen.getByText('10 m')).toBeInTheDocument()
    await waitFor(() => expect(drawn()?.[2]).toBe(10))
  })

  it('says why there is no picture', async () => {
    vi.mocked(commands.loadPlayerTrack).mockResolvedValue({
      status: 'error',
      error: { type: 'Database', message: 'query failed' },
    })
    open()
    expect(await screen.findByRole('alert')).toHaveTextContent('query failed')
    expect(button('Copy')).toBeDisabled()
    expect(button('Save')).toBeDisabled()
  })

  it('copies and saves the picture', async () => {
    vi.mocked(save).mockResolvedValue('/tmp/out/heatmap.png')
    const user = open()
    await waitFor(() => expect(button('Copy')).toBeEnabled())
    for (const name of ['Copy', 'Save'])
      expect(button(name)).toHaveTextContent('')
    await user.click(button('Copy'))
    await waitFor(() => expect(writeImage).toHaveBeenCalled())
    await user.click(button('Save'))
    await waitFor(() =>
      expect(writeFile).toHaveBeenCalledWith(
        '/tmp/out/heatmap.png',
        expect.any(Uint8Array)
      )
    )
    expect(vi.mocked(save).mock.calls[0]?.[0]?.defaultPath).toBe(
      `${mockProject.projectDir}/outputs/heatmap-1.png`
    )
  })
})

describe('the areas', () => {
  /** Ana is mostly in the left half-space, everybody else on the right wing. */
  const grid = (playerId: string) =>
    Array.from({ length: 210 * 136 }, (_, i) => {
      const y = 34 - (Math.floor(i / 210) + 0.5) / 2
      return (playerId === '1' ? y > 9.16 && y < 20.16 : y < -20.16)
        ? 0.1
        : 0.01
    })
  const answer = (
    playerId: string,
    regionSeconds: number,
    regions: number
  ): PlayerScope => ({
    seconds: 200,
    metres: 0,
    fastMetres: 0,
    accelerationSeconds: 0,
    turnSeconds: 0,
    rejectedSeconds: 0,
    actions: [],
    clips: [{ startMs: 9000, endMs: 12000, metres: 4, fastMetres: 0 }],
    grid: grid(playerId),
    regionSeconds,
    eachRegionSeconds: Array<number>(regions).fill(regionSeconds / regions),
    outsideSeconds: 1.5,
  })
  /** The row of a range that holds none of the player's time. */
  const nowhere = (playerId: string, regions: number): PlayerScope => ({
    ...answer(playerId, 0, regions),
    seconds: 0,
    outsideSeconds: 0,
    clips: [],
    grid: Array<number>(210 * 136).fill(0),
  })
  const asked = () => vi.mocked(commands.analyzePlayer).mock.calls.at(-1)?.[1]
  const analyze = () =>
    vi
      .spyOn(commands, 'analyzePlayer')
      .mockImplementation(async (_, request) => ({
        status: 'ok',
        data: {
          datasetId: 'd',
          hz: 25,
          needsConfirmation: false,
          rejectedPeriods: [],
          rows: request.scopes.map((ranges, i) => {
            const n = request.regions?.length ?? 0
            return ranges?.length
              ? answer(request.playerId, i ? 60 : 50, n)
              : nowhere(request.playerId, n)
          }),
        },
      }))
  const openAreas = async () => {
    analyze()
    const user = open()
    await user.click(radio('Areas'))
    await screen.findByText('25.0%')
    return user
  }

  const WHOLE = { rectangle: [-52.5, -34, 52.5, 34] }
  /** A drag, or a click, between shares of the pitch. */
  const point = (from: [number, number], to = from) => {
    const map = document.querySelector('svg.cursor-crosshair')!
    map.setPointerCapture = () => undefined
    map.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 105, height: 68 }) as DOMRect
    const at = ([x, y]: [number, number]) => ({
      clientX: 105 * x,
      clientY: 68 * y,
      pointerId: 1,
    })
    fireEvent.pointerDown(map, at(from))
    fireEvent.pointerMove(map, at(to))
    fireEvent.pointerUp(map, at(to))
  }

  it('opens on the channel where the player is most, until one is chosen', async () => {
    const user = await openAreas()
    expect(asked()?.regions).toEqual([{ channel: 1 }])
    expect(button('Left half-space')).toHaveAttribute('aria-pressed', 'true')
    await user.click(radio(/Bea/))
    await waitFor(() => expect(asked()?.playerId).toBe('3'))
    await waitFor(() => expect(asked()?.regions).toEqual([{ channel: -2 }]))
    // None at all is a choice too, which the next player keeps.
    await user.click(button('Right wing'))
    await waitFor(() => expect(asked()?.regions).toEqual([WHOLE]))
    await user.click(radio(/Ana/))
    await waitFor(() => expect(asked()?.playerId).toBe('1'))
    expect(await screen.findByText('25.0%')).toBeInTheDocument()
    expect(asked()?.regions).toEqual([WHOLE])
  })

  it('gives the share of a channel, what it is of, and the stays behind it', async () => {
    const user = await openAreas()
    await user.click(button('Left half-space'))
    await user.click(button('Right half-space'))
    await waitFor(() => expect(asked()?.regions).toEqual([{ channel: -1 }]))
    expect(await screen.findByText('(50 / 200 s)')).toBeInTheDocument()
    expect(screen.getByText('Off the pitch: 1.5 s')).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: '25.0%' }))
    // Data 9 s is (9 - 1) / 2 = 4 s of the video.
    expect(button('0:04.0 3.0 s, 4.0 m')).toBeInTheDocument()
  })

  it('takes several areas together and gives the share of each', async () => {
    const user = await openAreas()
    await user.click(button('Clear: Left half-space'))
    await user.click(button('Left wing'))
    // A click on the pitch chooses the channel there.
    point([0.5, 0.5])
    await waitFor(() =>
      expect(asked()?.regions).toEqual([{ channel: 2 }, { channel: 0 }])
    )
    expect(await screen.findByText('Left wing + Centre')).toBeInTheDocument()
    expect(screen.getAllByText('12.5%')).toHaveLength(2)

    // Every drag adds an area.
    point([0.5, 0.5], [0.8, 0.75])
    point([0.6, 0.25], [0.9, 0.5])
    await waitFor(() => expect(asked()?.regions).toHaveLength(4))
    expect(asked()?.regions?.[2]).toEqual({ rectangle: [0, -17, 31.5, 0] })
    expect(
      await screen.findByText(
        'Left wing + Centre + Drawn area 1 + Drawn area 2'
      )
    ).toBeInTheDocument()

    await user.click(button('Clear: Drawn area 1'))
    await user.click(button('Clear: Left wing'))
    point([0.5, 0.5])
    await waitFor(() => expect(asked()?.regions).toHaveLength(1))
    expect(asked()?.regions?.[0]).toEqual({ rectangle: [10.5, 0, 42, 17] })
    await user.click(
      await screen.findByRole('button', { name: 'Clear: Drawn area' })
    )
    await waitFor(() => expect(asked()?.regions).toEqual([WHOLE]))
  })

  /** The table by rows. */
  const rows = () =>
    screen
      .getAllByRole('row')
      .map(row =>
        [...row.children].map(cell =>
          cell.textContent.replace(/\s+/g, ' ').trim()
        )
      )
  const second = () => button(/^Compared with/)
  const choose = async (
    user: ReturnType<typeof userEvent.setup>,
    entry: string | RegExp,
    choice: RegExp
  ) => {
    await user.click(button(entry))
    await user.click(
      await screen.findByRole(
        /players/.test(String(entry)) ? 'option' : 'menuitem',
        {
          name: choice,
        }
      )
    )
  }

  it('compares every area between two times', async () => {
    const user = await openAreas()
    await user.click(button('Left wing'))
    await choose(user, 'Compare periods', /^First half vs/)
    await waitFor(() => expect(rows()).toHaveLength(4))
    await waitFor(() => expect(rows()[1]?.[3]).toBe('+5.0 pp'))
    expect(rows()[0]).toEqual([
      'Share of time in the area',
      'First half',
      'Second half',
      'Second half − First half',
    ])
    expect(rows()[2]?.slice(1)).toEqual(['12.5%', '15.0%', '+2.5 pp'])
  })

  it('compares two times side by side, or by their difference', async () => {
    const user = await openAreas()
    await choose(user, 'Compare periods', /^Another time/)
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Time Filter' }),
      'sh'
    )
    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(asked()?.scopes).toEqual([[[0, 5000000]], [[3600000, 5000000]]])
    )
    expect(await screen.findByText('30.0%')).toBeInTheDocument()
    expect(screen.getByText('+5.0')).toBeInTheDocument()
    // One player, named once.
    expect(screen.getByText('10 Ana')).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: 'Player' })).toBeNull()
    expect(screen.queryByRole('radio', { name: 'Heatmap' })).toBeNull()
    await user.click(radio('Difference'))
    expect(
      screen.getByRole('img', { name: 'Second half − Full Match' })
    ).toBeInTheDocument()
    expect(screen.getByText('More: Full Match')).toBeInTheDocument()
    expect(screen.getByText('More: Second half')).toBeInTheDocument()
    // Ending keeps the conditions of the second.
    await user.click(button('End comparison'))
    expect(radio('Areas')).toBeChecked()
    await waitFor(() => expect(asked()?.scopes).toEqual([[[3600000, 5000000]]]))
    await user.click(radio(/Bea/))
    await waitFor(() => expect(asked()?.playerId).toBe('3'))
    expect(asked()?.scopes).toHaveLength(1)
  })

  it('compares two players in the same area, and opens the stays of either', async () => {
    const shares: Record<string, [number, number]> = {
      '1': [480, 2400],
      '2': [540, 1800],
    }
    vi.spyOn(commands, 'analyzePlayer').mockImplementation(
      async (_, request) => {
        const [regionSeconds, seconds] = shares[request.playerId]!
        return {
          status: 'ok',
          data: {
            datasetId: 'd',
            hz: 25,
            needsConfirmation: false,
            rejectedPeriods: [],
            rows: request.scopes.map(() => ({
              ...answer(request.playerId, regionSeconds, 1),
              seconds,
              outsideSeconds: 0,
            })),
          },
        }
      }
    )
    const user = open()
    await user.click(radio('Areas'))
    await user.click(
      await screen.findByRole('button', { name: 'Right half-space' })
    )
    await user.click(button('Left half-space'))
    await choose(user, 'Compare players', /Eve/)
    await waitFor(() => expect(second()).toHaveFocus())
    await waitFor(() =>
      expect(rows()).toEqual([
        [
          'Share of time in the area',
          'Home (Reds) 10 Ana',
          'Away (Blues) 9 Eve',
          'Eve − Ana',
        ],
        [
          'Right half-space ×',
          '20.0% (480 / 2400 s)',
          '30.0% (540 / 1800 s)',
          '+10.0 pp',
        ],
      ])
    )
    expect(asked()).toMatchObject({ playerId: '2', regions: [{ channel: -1 }] })
    const calls = vi.mocked(commands.analyzePlayer).mock.calls.length
    fireEvent.change(screen.getByRole('slider', { name: /Smoothing/ }), {
      target: { value: '10' },
    })
    await user.click(radio('Difference'))
    expect(screen.getByRole('img', { name: 'Eve − Ana' })).toBeInTheDocument()
    expect(screen.getByText('More: Ana')).toBeInTheDocument()
    expect(rows()[1]?.[3]).toBe('+10.0 pp')
    expect(commands.analyzePlayer).toHaveBeenCalledTimes(calls)

    await user.click(button('30.0%'))
    const review = () => screen.queryByRole('region', { name: 'Video review' })
    expect(review()).toHaveTextContent('Eve, Right half-space')
    await user.click(button('Centre'))
    await waitFor(() => expect(review()).toBeNull())
  })

  it('comes from the heatmap and leads back to it', async () => {
    analyze()
    const user = open()
    await waitFor(() => expect(button('Copy')).toBeEnabled())
    // Looking for a player leaves the heatmap in place.
    await user.click(button('Compare players'))
    expect(screen.getByRole('img', { name: 'Ana', hidden: true })).toBeVisible()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(button('Compare players')).toHaveFocus())
    expect(commands.analyzePlayer).not.toHaveBeenCalled()

    await choose(user, 'Compare players', /Bea/)
    expect(await screen.findByText('Share of time in the area')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull()
    expect(screen.queryByRole('radiogroup', { name: 'Player' })).toBeNull()
    // The area where the first player is most holds for both.
    await waitFor(() => expect(asked()?.regions).toEqual([{ channel: 1 }]))
    await user.click(button('End comparison'))
    expect(button('Compare players')).toHaveFocus()
    expect(radio('Heatmap')).toBeChecked()
    expect(radio(/Ana/)).toBeChecked()
    await waitFor(() => expect(button('Copy')).toBeEnabled())
  })

  it('names both sides of a CSV before its pitch is confirmed', async () => {
    const answerNow = analyze().getMockImplementation()!
    vi.mocked(commands.analyzePlayer).mockImplementation(
      async (project, request) => {
        const answer = await answerNow(project, request)
        return request.confirmCsv || answer.status === 'error'
          ? answer
          : {
              status: 'ok',
              data: { ...answer.data, needsConfirmation: true, rows: [] },
            }
      }
    )
    const user = open()
    await choose(user, 'Compare players', /Bea/)
    await waitFor(() => expect(second()).toHaveFocus())
    const confirm = await screen.findByRole('button', { name: /^Confirm/ })
    expect(rows().at(-1)).toEqual(['Whole pitch', '—', '—', '—'])
    expect(rows()[0]?.slice(1)).toEqual([
      'Home (Reds) 10 Ana',
      'Home (Reds) 11 Bea',
      'Bea − Ana',
    ])
    await user.click(confirm)
    await waitFor(() =>
      expect(rows().at(-1)?.slice(1)).toEqual([
        expect.stringMatching(/^25\.0%/),
        expect.stringMatching(/^25\.0%/),
        '0.0 pp',
      ])
    )
    expect(rows().at(-1)?.[0]).toMatch(/^Left half-space/)
  })

  it('ends a comparison with the dataset', async () => {
    const user = await openAreas()
    await choose(user, 'Compare players', /Bea/)
    await screen.findByText('Share of time in the area')
    act(() =>
      useTrackingStore.setState(s => ({
        providerAnalysis: { ...s.providerAnalysis! },
      }))
    )
    expect(screen.queryByRole('button', { name: 'End comparison' })).toBeNull()
    expect(radio(/Ana/)).toBeChecked()
  })

  it('takes the area from the first player, however late the answer', async () => {
    const answerNow = analyze().getMockImplementation()!
    let answerFirst = () => {}
    vi.mocked(commands.analyzePlayer).mockImplementation(
      async (project, request) => {
        if (request.playerId === '1')
          await new Promise<void>(resolve => {
            answerFirst = resolve
          })
        return answerNow(project, request)
      }
    )
    const user = open()
    await choose(user, 'Compare players', /Bea/)
    // The second is known, and is most on the right wing.
    expect(await screen.findByText('25.0%')).toBeVisible()
    await act(async () => answerFirst())
    await waitFor(() => expect(button('Left half-space')).toBePressed())
    await act(async () => answerFirst())
    const areas = vi
      .mocked(commands.analyzePlayer)
      .mock.calls.map(([, { regions }]) => JSON.stringify(regions))
    expect(new Set(areas)).toEqual(
      new Set([[WHOLE], [{ channel: 1 }]].map(of => JSON.stringify(of)))
    )
  })

  it('keeps the difference while one player waits for another area', async () => {
    const answerNow = analyze().getMockImplementation()!
    const user = open()
    await choose(user, 'Compare players', /Bea/)
    await waitFor(() => expect(radio('Difference')).toBeEnabled())
    await user.click(radio('Difference'))
    const map = () => screen.queryByRole('img', { name: 'Bea − Ana' })
    expect(map()).toBeInTheDocument()
    let answerSecond = () => {}
    vi.mocked(commands.analyzePlayer).mockImplementation(
      async (project, request) => {
        if (request.playerId === '3')
          await new Promise<void>(resolve => {
            answerSecond = resolve
          })
        return answerNow(project, request)
      }
    )
    await user.click(button('Centre'))
    // Ana has answered: the pictures are the same in any area.
    await waitFor(() => expect(rows().at(-1)?.[1]).toBe('12.5%'))
    expect(rows().at(-1)?.slice(2)).toEqual(['', ''])
    expect(map()).toBeInTheDocument()
    await act(async () => answerSecond())
    expect(rows().at(-1)?.slice(2)).toEqual(['12.5%', '0.0 pp'])
  })

  it('stays with the first player, whom the filter may leave out', async () => {
    analyze()
    const user = open()
    await choose(user, 'Compare periods', /^Another time/)
    // Even before anything is compared nobody else takes the place.
    setFilter({ team: 'away' })
    await user.keyboard('{Escape}')
    await screen.findByText('Not in the chosen team')
    expect(rows()[0]?.slice(1, 3)).toEqual(['Both teams', 'Away (Blues)'])
    expect(radio('Difference')).toBeDisabled()
    expect(radio('Difference')).toHaveAccessibleDescription(
      'Not in the chosen team'
    )
    await user.click(button('End comparison'))
    expect(listed()).toEqual(['9Eve'])
    expect(radio(/Eve/)).not.toBeChecked()
    expect(screen.getByRole('img', { name: 'Ana' })).toBeInTheDocument()
    expect(await screen.findByText('Not in the chosen team')).toBeVisible()
    // Listed again, the player follows the filter as before.
    setFilter({})
    expect(radio(/Ana/)).toBeChecked()
    setFilter({ team: 'away' })
    expect(radio(/Eve/)).toBeChecked()
  })

  it('compares two ranges of video frames, which rule out the halves', async () => {
    const user = await openAreas()
    await choose(user, 'Compare periods', /^Video frames/)
    const [from, to] = [1, 2].map(i =>
      screen.getByLabelText(`Video frames ${i}`)
    )
    expect(from).toHaveFocus()
    await user.type(from!, '100')
    await user.type(to!, '200')
    await user.click(screen.getAllByRole('button', { name: 'Apply' }).at(-1)!)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(second()).toHaveFocus())
    // Data time is 2 × video time + 1.
    await waitFor(() => expect(asked()?.scopes[1]).toEqual([[9000, 17000]]))
    expect(rows()[0]?.slice(1, 3)).toEqual([
      'Full Match',
      'Video frames 100–200',
    ])
    await user.click(second())
    await user.click(
      await screen.findByRole('menuitem', { name: /^Video frames/ })
    )
    expect(screen.getByLabelText('Video frames 1')).toHaveValue(100)
    await user.keyboard('{Escape}')
    await user.click(second())
    const halves = await screen.findByRole('menuitem', { name: /^First half/ })
    expect(halves).toHaveTextContent('Clear the video frames first')
    await user.click(halves)
    expect(
      useUIStore.getState().timelineFilters[mockProject.id]
    ).toBeUndefined()
    await user.keyboard('{Escape}')

    // The panel stays, with the focus, while the maps make room for others.
    await user.click(button(/^Exact range/))
    const frames = () => screen.getByLabelText('Video frames 1')
    const panel = frames().closest('[role="dialog"]')
    await user.click(button('Clear'))
    await screen.findByText('Choose another time or annotation')
    expect(frames()).toHaveValue(null)
    expect(panel).toContainElement(frames())
    expect(panel).toHaveFocus()
    await user.type(frames(), '100')
    await user.type(screen.getByLabelText('Video frames 2'), '200{Enter}')
    // What is behind the panel is hidden from everybody else.
    await screen.findByRole('button', { name: /^Compared with/, hidden: true })
    expect(panel).toContainElement(frames())
    expect(panel).toHaveFocus()
  })

  it('aligns two players only when both attack to the right', async () => {
    useTrackingStore.setState({
      trackedPlayers: [
        players[2],
        { playerId: '4', teamId: 'x', side: null },
        { playerId: '5', teamId: 'x', side: null },
      ],
    })
    const user = await openAreas()
    await choose(user, 'Compare players', /^4/)
    expect(
      await screen.findByText(/^Attacking direction unknown/, {
        selector: '[role="status"]',
      })
    ).toBeVisible()
    await waitFor(() => expect(asked()?.playerId).toBe('4'))
    expect(asked()?.regions).toEqual([WHOLE])
    expect(screen.queryByRole('group', { name: 'Channels' })).toBeNull()
    expect(rows().some(of => of[1]?.includes('%'))).toBe(false)
    expect(screen.getByRole('img', { name: 'Ana' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '4' })).toBeInTheDocument()
    expect(screen.getAllByText(/^Attacking direction →/)).toHaveLength(1)
    expect(radio('Difference')).toBeDisabled()
    expect(radio('Difference')).toHaveAccessibleDescription(
      /^Attacking direction unknown/
    )
    // Only the picture is left to look at: a drag marks no area.
    expect(document.querySelector('svg.cursor-crosshair')).toBeNull()
    // The areas chosen before come back with the single player.
    await user.click(button('End comparison'))
    await waitFor(() => expect(asked()?.regions).toEqual([{ channel: 1 }]))
  })

  it('compares rectangles of one player whose direction is unknown', async () => {
    useTrackingStore.setState({
      trackedPlayers: [{ playerId: '1', teamId: '20', side: null }],
    })
    const user = await openAreas()
    await choose(user, 'Compare periods', /^First half vs/)
    await waitFor(() => expect(rows()[1]?.[3]).toBe('+5.0 pp'))
    point([0.5, 0.5], [0.8, 0.75])
    await waitFor(() =>
      expect(asked()?.regions).toEqual([{ rectangle: [0, -17, 31.5, 0] }])
    )
    await waitFor(() => expect(radio('Difference')).toBeEnabled())
  })

  it('has no difference where one side was never on the pitch', async () => {
    vi.spyOn(commands, 'analyzePlayer').mockImplementation(
      async (_, request) => ({
        status: 'ok',
        data: {
          datasetId: 'd',
          hz: 25,
          needsConfirmation: false,
          rejectedPeriods: [],
          rows: request.scopes.map(() =>
            request.playerId === '3' ? nowhere('3', 1) : answer('1', 0, 1)
          ),
        },
      })
    )
    const user = open()
    await user.click(radio('Areas'))
    await choose(user, 'Compare players', /Bea/)
    // Never in the area is a share of zero; never on the pitch is none.
    await waitFor(() =>
      expect(rows().at(-1)?.slice(1)).toEqual([
        '0.0% (0 / 200 s)Off the pitch: 1.5 s',
        '—',
        '—',
      ])
    )
    expect(screen.getByText('No valid tracking')).toBeVisible()
    expect(radio('Difference')).toBeDisabled()
  })

  it('has no channels without a direction of attack', async () => {
    useTrackingStore.setState({
      trackedPlayers: [{ playerId: '1', teamId: '20', side: null }],
    })
    await openAreas()
    expect(asked()?.regions).toEqual([WHOLE])
    expect(screen.queryByRole('group', { name: 'Channels' })).toBeNull()
    expect(screen.queryByText(/^Attack/)).toBeNull()
  })

  it('takes an area and video frames in numbers', async () => {
    const user = await openAreas()
    await user.click(button('Exact range'))
    for (const [name, value] of [
      ['x1', '10'],
      ['y1', '-5'],
      ['x2', '20'],
      ['y2', '5'],
    ] as const) {
      const input = screen.getByLabelText(new RegExp(`${name}$`))
      await user.clear(input)
      await user.type(input, value)
    }
    await user.click(screen.getAllByRole('button', { name: 'Apply' })[0]!)
    await waitFor(() =>
      expect(asked()?.regions).toEqual([
        { channel: 1 },
        { rectangle: [10, -5, 20, 5] },
      ])
    )
    // The next line is for another area, and the first stays to be changed.
    expect(screen.getByLabelText('2 x1')).toHaveValue(null)
    const x1 = screen.getByLabelText('1 x1')
    expect(x1.closest('[role="dialog"]')).toHaveFocus()
    await user.clear(x1)
    await user.type(x1, '12')
    await user.click(screen.getAllByRole('button', { name: 'Apply' })[0]!)
    await waitFor(() =>
      expect(asked()?.regions?.[1]).toEqual({ rectangle: [12, -5, 20, 5] })
    )
  })
})
