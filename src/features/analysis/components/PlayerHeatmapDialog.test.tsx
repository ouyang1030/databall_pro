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
  const asked = () => vi.mocked(commands.analyzePlayer).mock.calls.at(-1)?.[1]
  const openAreas = async () => {
    vi.spyOn(commands, 'analyzePlayer').mockImplementation(
      async (_, request) => ({
        status: 'ok',
        data: {
          datasetId: 'd',
          hz: 25,
          needsConfirmation: false,
          rejectedPeriods: [],
          rows: request.scopes.map((_, i) =>
            answer(request.playerId, i ? 60 : 50, request.regions?.length ?? 0)
          ),
        },
      })
    )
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

  it('compares every area between two times', async () => {
    const user = await openAreas()
    await user.click(button('Left wing'))
    await user.click(button('Compare'))
    await user.keyboard('{Escape}')
    const rows = () =>
      screen.getAllByRole('row').map(of => of.textContent.replace(/\s+/g, ' '))
    await waitFor(() => expect(rows()).toHaveLength(4))
    await waitFor(() => expect(rows()[1]).toContain('+5.0 pp'))
    expect(rows()[2]).toContain('12.5%15.0%+2.5 pp')
  })

  it('compares two times side by side, or by their difference', async () => {
    const user = await openAreas()
    await user.click(button('Compare'))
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
    await user.click(radio('Difference'))
    expect(screen.getByText('More in A')).toBeInTheDocument()
    expect(screen.getByText('More in B')).toBeInTheDocument()
    // The heatmap shows one time only, and the comparison waits.
    await user.click(radio('Heatmap'))
    expect(screen.queryByRole('button', { name: 'End comparison' })).toBeNull()
    await user.click(radio('Areas'))
    expect(button('End comparison')).toBeInTheDocument()
    // Ending keeps the conditions of B.
    await user.click(button('End comparison'))
    await waitFor(() => expect(asked()?.scopes).toEqual([[[3600000, 5000000]]]))
    await user.click(button('Compare'))
    await user.keyboard('{Escape}')
    // Another player is another question.
    await user.click(radio('Heatmap'))
    await user.click(radio(/Bea/))
    await user.click(radio('Areas'))
    await waitFor(() => expect(asked()?.scopes).toHaveLength(1))
    expect(asked()?.playerId).toBe('3')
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
    await user.clear(x1)
    await user.type(x1, '12')
    await user.click(screen.getAllByRole('button', { name: 'Apply' })[0]!)
    await waitFor(() =>
      expect(asked()?.regions?.[1]).toEqual({ rectangle: [12, -5, 20, 5] })
    )
  })
})
