import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import {
  mockAnalysis,
  mockAnnotation,
  mockEvent,
  mockProject,
} from '@/test/mocks'
import { useUIStore } from '@/shared/stores/uiStore'
import { NO_FILTER } from '@/features/timeline/utils/timelineFilter'
import { useClipPlaylistStore } from '@/features/timeline/stores/clipPlaylistStore'
import { DescriptiveStatsDialog } from './DescriptiveStatsDialog'

function event(timestamp: number, eventType: string, teamId = 'h') {
  return {
    ...mockEvent,
    eventId: String(timestamp),
    timestamp,
    eventType,
    teamId,
    teamSide: null,
    frameId: null,
    periodId: 1,
    x: null,
    y: null,
    playerId: 'p',
    receiverId: null,
    subtype: null,
    outcome: true,
  }
}

beforeEach(() => {
  useUIStore.setState({ timelineFilters: {} })
  useProjectStore.setState({ currentProject: mockProject })
  usePlaybackStore.setState({
    fps: 25,
    frameIndex: { fps: 25, count: 0, ptsMs: [] },
    isVideoLoaded: true,
    totalFrames: 5000,
    duration: 200,
  })
  useTrackingStore.setState({
    providerAnalysis: {
      ...mockAnalysis,
      teams: [
        { teamId: 'h', side: 'Home', name: 'Reds' },
        { teamId: 'a', side: 'Away', name: 'Blues' },
      ],
      players: [
        { playerId: 'p', teamId: 'h', name: 'Ana', jersey: 10, side: 'home' },
      ],
      periodStarts: [[1, 0]],
      events: [
        event(11, 'pass'),
        event(12, 'tackle', 'a'),
        event(16, 'shot'),
        event(31, 'pass'),
      ],
    },
    syncOffset: 1,
    driftRate: 2,
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useClipPlaylistStore.getState().end()
  useTrackingStore.setState(useTrackingStore.getInitialState())
  useProjectStore.setState(useProjectStore.getInitialState())
  useAnnotationStore.setState(useAnnotationStore.getInitialState())
  usePlaybackStore.setState(usePlaybackStore.getInitialState())
})
async function choose(label: string, name: string) {
  const user = userEvent.setup()
  await user.click(screen.getByRole('combobox', { name: label }))
  await user.click(screen.getByRole('option', { name }))
}
describe('Descriptive Statistics', () => {
  it('uses only project data and adjusts the hierarchy to actual fields', async () => {
    useAnnotationStore.setState({
      annotations: [
        { ...mockAnnotation, projectId: 'elsewhere' },
        {
          ...mockAnnotation,
          coderId: 'FIFA',
          schemeVersion: 'FIFA-phase-v2',
          team: 'home',
          label: '',
          category: 'In Possession',
          subcategory: 'BUILD UP',
          qualifiers: [{ group: 'Pressure', text: 'Low' }],
        },
      ],
    })
    const user = userEvent.setup()
    render(<DescriptiveStatsDialog open onOpenChange={vi.fn()} />)
    expect(
      screen.getByRole('combobox', { name: 'Data source' })
    ).toHaveTextContent('FIFA phases')
    await choose('Level 3', 'Qualifiers · Pressure')
    await choose('Metric', 'Duration (Time)')
    expect(
      screen.getByLabelText('In Possession / BUILD UP / Low')
    ).toBeInTheDocument()
    await user.click(screen.getByRole('combobox', { name: 'Data source' }))
    expect(screen.getAllByRole('option')).toHaveLength(2)
    expect(
      screen.getByRole('group', { name: 'Timeline annotations' })
    ).toHaveTextContent('FIFA phases')
    expect(
      screen.getByRole('group', { name: 'Bundle data' })
    ).toHaveTextContent('Event data')
    await user.click(screen.getByRole('option', { name: 'Event data' }))
    expect(screen.queryByRole('combobox', { name: 'Metric' })).toBeNull()
    await choose('Level 1', 'Team')
    expect(screen.getByLabelText('Reds')).toHaveAttribute('fill', '#EF4444')
    expect(screen.getByLabelText('Blues')).toHaveAttribute('fill', '#3B82F6')
    await choose('Level 1', 'Event type')
    await user.click(screen.getByRole('button', { name: 'Change filter' }))
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Team' }),
      'Home (Reds)'
    )
    await user.keyboard('{Escape}')
    expect(screen.getByText('Records · 3')).toBeInTheDocument()
    await choose('Level 1', 'Player')
    expect(screen.getByRole('combobox', { name: 'Level 2' })).toHaveTextContent(
      'Event type'
    )
    await choose('Level 3', 'None')
    await user.click(screen.getByRole('tab', { name: 'Transition Sankey' }))
    await user.click(screen.getByRole('tab', { name: 'Sunburst Chart' }))
    expect(screen.getByRole('combobox', { name: 'Level 1' })).toHaveTextContent(
      'Player'
    )
    expect(screen.getByRole('combobox', { name: 'Level 3' })).toHaveTextContent(
      'None'
    )
    expect(screen.getByLabelText('Ana / pass')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Transition Sankey' }))
    await choose('Data source', 'FIFA phases')
    expect(
      screen.getByRole('combobox', { name: 'Transition dimension' })
    ).toHaveTextContent('Phases')
    await user.click(screen.getByRole('tab', { name: 'Sunburst Chart' }))
    await user.click(screen.getByLabelText('In Possession / BUILD UP'))
    await user.click(
      await screen.findByRole('button', { name: 'Go to timeline' })
    )
    expect(usePlaybackStore.getState().seekTrigger?.frame).toBe(
      mockAnnotation.startFrame
    )
  })
  it('counts the annotations the shared filter passes, from its sources', async () => {
    const annotation = (
      id: string,
      team: 'home' | 'away' | null,
      fields: object = {}
    ) => ({ ...mockAnnotation, id, team, category: 'Press', ...fields })
    const fifa = (kind: string) => ({
      coderId: 'FIFA',
      schemeVersion: `FIFA-${kind}-v2`,
    })
    useAnnotationStore.setState({
      annotations: [
        annotation('a', 'home', { notes: 'good' }),
        annotation('b', 'away'),
        annotation('c', null),
        annotation('d', 'home', fifa('phase')),
        annotation('e', 'home', fifa('event')),
      ],
    })
    const filter = (change: object) =>
      act(() =>
        useUIStore
          .getState()
          .setTimelineFilter(mockProject.id, { ...NO_FILTER, ...change })
      )
    const user = userEvent.setup()
    render(<DescriptiveStatsDialog open onOpenChange={vi.fn()} />)
    const sources = async () => {
      await user.click(screen.getByRole('combobox', { name: 'Data source' }))
      const names = screen.getAllByRole('option').map(o => o.textContent)
      await user.keyboard('{Escape}')
      return names
    }
    expect(await sources()).toEqual([
      'My annotations',
      'FIFA phases',
      'Event data',
    ])
    await choose('Data source', 'My annotations')
    expect(screen.getByText('Records · 3')).toBeInTheDocument()
    filter({ team: 'home' })
    // Those without a team count for either.
    expect(screen.getByText('Records · 2')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Team' })).toBeNull()
    filter({ team: 'home', hasNotes: true })
    expect(screen.getByText('Records · 1')).toBeInTheDocument()
    expect(screen.queryByText(/event data uses only/)).toBeNull()
    // Events: of the chosen team only, and nothing else of the filter.
    await choose('Data source', 'Event data')
    expect(screen.getByText('Records · 3')).toBeInTheDocument()
    expect(screen.getByText(/event data uses only/)).toBeInTheDocument()
    filter({ sources: ['event'] })
    expect(await sources()).toEqual(['FIFA events', 'Event data'])
  })
  it('keeps the filter within reach when its sources hold nothing', async () => {
    useTrackingStore.setState({ providerAnalysis: null })
    useAnnotationStore.setState({
      annotations: [
        {
          ...mockAnnotation,
          coderId: 'FIFA',
          schemeVersion: 'FIFA-phase-v2',
        },
      ],
    })
    useUIStore
      .getState()
      .setTimelineFilter(mockProject.id, { ...NO_FILTER, sources: [null] })
    const user = userEvent.setup()
    render(<DescriptiveStatsDialog open onOpenChange={vi.fn()} />)
    expect(screen.queryByRole('combobox', { name: 'Data source' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Clear all' }))
    expect(
      screen.getByRole('combobox', { name: 'Data source' })
    ).toHaveTextContent('FIFA phases')
  })
  it('previews point clips, advances continuously and jumps to the actual event frame', async () => {
    const pause = vi
      .spyOn(HTMLMediaElement.prototype, 'pause')
      .mockImplementation(() => {})
    usePlaybackStore.setState({ isPlaying: true })
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockResolvedValue(undefined)
    const close = vi.fn()
    const user = userEvent.setup()
    render(<DescriptiveStatsDialog open onOpenChange={close} />)
    await user.click(screen.getByLabelText('pass'))
    const video = await screen.findByLabelText<HTMLVideoElement>(
      'Video review',
      { selector: 'video' }
    )
    Object.defineProperties(video, {
      readyState: { value: 1 },
      duration: { value: 200 },
      paused: { value: false },
    })
    fireEvent.loadedMetadata(video)
    expect(video.currentTime).toBe(2)
    fireEvent.play(video)
    expect(usePlaybackStore.getState().playRequest?.playing).toBe(false)
    await user.click(
      screen.getByRole('checkbox', { name: 'Play continuously' })
    )
    video.currentTime = 8
    fireEvent.timeUpdate(video)
    expect(play).toHaveBeenCalledOnce()
    expect(video.currentTime).toBe(12)
    await user.click(screen.getByRole('button', { name: 'Go to timeline' }))
    expect(usePlaybackStore.getState().seekTrigger?.frame).toBe(375)
    expect(close).toHaveBeenCalledWith(false)
    await user.click(screen.getByLabelText('pass / Ana'))
    expect(pause).toHaveBeenCalledOnce()
  })
  it('keeps only the selected leaf and honors the selected clip even before metadata loads', async () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockResolvedValue(undefined)
    const data = useTrackingStore.getState().providerAnalysis!
    useTrackingStore.setState({
      providerAnalysis: {
        ...data,
        events: [
          event(10.04, 'clearance'),
          { ...event(12, 'clearance'), outcome: false },
          { ...event(14, 'clearance'), playerId: 'other' },
          event(31, 'clearance'),
        ],
      },
    })
    const user = userEvent.setup()
    render(<DescriptiveStatsDialog open onOpenChange={vi.fn()} />)
    await choose('Level 1', 'Outcome')
    await user.click(screen.getByLabelText('Successful / Ana / clearance'))
    const buttons = screen.getAllByRole('button', {
      name: /Reds · Ana · clearance/,
    })
    expect(buttons).toHaveLength(2)
    expect(
      screen.queryByRole('button', { name: /other · clearance/ })
    ).toBeNull()
    const video = await screen.findByLabelText<HTMLVideoElement>(
      'Video review',
      { selector: 'video' }
    )
    await user.click(buttons[1]!)
    expect(play).not.toHaveBeenCalled()
    Object.defineProperties(video, {
      readyState: { value: 1 },
      duration: { value: 200 },
    })
    fireEvent.loadedMetadata(video)
    expect(video.currentTime).toBe(12)
    expect(play).toHaveBeenCalledOnce()
    await user.click(buttons[0]!)
    expect(video.currentTime).toBeCloseTo(1.52)
    await user.click(screen.getByRole('button', { name: 'Go to timeline' }))
    expect(usePlaybackStore.getState().seekTrigger?.frame).toBe(113)
  })
  it('plays each occurrence of a transition through its target, then jumps to the chosen origin using frame timestamps', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 600, 360)
    )
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    const pause = vi
      .spyOn(HTMLMediaElement.prototype, 'pause')
      .mockImplementation(() => {})
    const data = useTrackingStore.getState().providerAnalysis!
    useTrackingStore.setState({
      providerAnalysis: {
        ...data,
        events: [...data.events, event(37, 'shot')],
      },
    })
    const ptsMs = Array.from(
      { length: 600 },
      (_, i) => i * 40 + Math.floor(i / 10)
    )
    usePlaybackStore.setState({
      frameIndex: { fps: 25, count: 600, ptsMs },
      isPlaying: true,
    })
    const user = userEvent.setup()
    render(<DescriptiveStatsDialog open onOpenChange={vi.fn()} />)
    await user.click(screen.getByRole('tab', { name: 'Transition Sankey' }))
    await user.click(
      await screen.findByLabelText('pass → shot', { selector: 'path' })
    )
    const video = await screen.findByLabelText<HTMLVideoElement>(
      'Video review',
      { selector: 'video' }
    )
    Object.defineProperties(video, {
      readyState: { value: 1 },
      duration: { value: 200 },
      paused: { value: false },
    })
    fireEvent.loadedMetadata(video)
    expect(video.currentTime).toBe(2)
    await user.click(
      screen.getByRole('checkbox', { name: 'Play continuously' })
    )
    video.currentTime = 8
    fireEvent.timeUpdate(video)
    expect(video.currentTime).toBe(8)
    video.currentTime = 10.5
    fireEvent.timeUpdate(video)
    expect(video.currentTime).toBe(12)
    expect(
      screen.getByRole('button', {
        name: /0:15\s*Reds · Ana · pass → Reds · Ana · shot/,
      })
    ).toHaveAttribute('aria-current', 'true')
    video.currentTime = 21
    fireEvent.timeUpdate(video)
    expect(pause).toHaveBeenCalledOnce()
    await user.click(screen.getByRole('button', { name: 'Go to timeline' }))
    expect(usePlaybackStore.getState().playRequest?.playing).toBe(false)
    expect(usePlaybackStore.getState().seekTrigger?.frame).toBe(374)
  })
  it('opens the actual Sankey link with matching same-team clips', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 600, 360)
    )
    const user = userEvent.setup()
    render(<DescriptiveStatsDialog open onOpenChange={vi.fn()} />)
    await user.click(screen.getByRole('tab', { name: 'Transition Sankey' }))
    const link = await screen.findByLabelText('pass → shot', {
      selector: 'path',
    })
    await user.click(link)
    expect(
      await screen.findByRole('button', {
        name: /Reds · Ana · pass → Reds · Ana · shot/,
      })
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Go to timeline' }))
    expect(usePlaybackStore.getState().seekTrigger?.frame).toBe(125)
  })
  it('lists only the groups that hold a source', async () => {
    useTrackingStore.setState({ providerAnalysis: null })
    useAnnotationStore.setState({
      annotations: [{ ...mockAnnotation, coderId: 'user' }],
    })
    const user = userEvent.setup()
    render(<DescriptiveStatsDialog open onOpenChange={vi.fn()} />)
    await user.click(screen.getByRole('combobox', { name: 'Data source' }))
    expect(
      screen.getByRole('group', { name: 'Timeline annotations' })
    ).toHaveTextContent('My annotations')
    expect(screen.queryByRole('group', { name: 'Bundle data' })).toBeNull()
  })
})
