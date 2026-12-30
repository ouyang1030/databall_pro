import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { commands } from '@/lib/bindings'
import { TimelinePanel } from './TimelinePanel'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { mockAnalysis } from '@/test/mocks'

describe('TimelinePanel', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    usePlaybackStore.setState({
      duration: 100,
      isVideoLoaded: true,
      currentFrame: 0,
      fps: 30,
      frameIndex: null,
    })
    useProjectStore.setState({ currentProject: { id: 'p1' } as any })
    useAnnotationStore.setState({
      annotations: [
        {
          id: '1',
          projectId: 'p1',
          startFrame: 0,
          endFrame: 60, // Ensure width > 20px (at 20px/s, 2s = 40px)
          label: 'Test Clip',
          category: 'Phase A',
          qualifiers: [],
        } as any,
      ],
    })
    useCodeWindowStore.setState({ layout: null })
  })

  it('renders no video indicator when no video loaded', () => {
    usePlaybackStore.setState({ isVideoLoaded: false })
    render(<TimelinePanel />)
    // Component shows "(no video)" text after "Timeline" when no video loaded
    expect(screen.getByText(/no video/i)).toBeDefined()
  })

  it('renders timeline when video loaded', () => {
    render(<TimelinePanel />)
    expect(screen.getByText('Timeline')).toBeDefined()
    expect(screen.queryByText('Load a video to view timeline')).toBeNull()
  })

  it('renders annotations', () => {
    render(<TimelinePanel />)
    // Should find the category header
    expect(screen.getByText('Phase A')).toBeDefined()
    // Should find the clip label
    expect(screen.getByText('Test Clip')).toBeDefined()
  })

  it('passes the scrolling viewport to clip resizing', () => {
    usePlaybackStore.setState({
      currentFrame: 90,
      totalFrames: 3000,
      isPlaying: false,
    })
    const update = vi.fn().mockResolvedValue(null)
    const originalUpdate = useAnnotationStore.getState().updateAnnotation
    useAnnotationStore.setState({ updateAnnotation: update })
    useProjectStore.setState({
      currentProject: { id: 'p1', projectDir: '/tmp/project' } as any,
    })
    const { container, unmount } = render(<TimelinePanel />)
    const clip = container.querySelector<HTMLElement>('[data-annotation-id]')!
    const viewport = clip.closest<HTMLElement>('.overflow-auto')!
    vi.spyOn(clip, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 40,
      bottom: 50,
    } as DOMRect)
    fireEvent.pointerDown(clip, { button: 0, clientX: 38, pointerId: 1 })
    fireEvent.pointerMove(clip, { clientX: 42, pointerId: 1 })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    viewport.scrollLeft = 12
    fireEvent.scroll(viewport)
    expect(screen.getByRole('status')).toHaveTextContent('Snapped to frame 90')
    fireEvent.pointerCancel(clip)
    expect(update).not.toHaveBeenCalled()
    unmount()
    useAnnotationStore.setState({ updateAnnotation: originalUpdate })
    useProjectStore.setState({ currentProject: null })
  })

  describe('giving a point tag an end frame in the preview', () => {
    const point = {
      id: '1',
      projectId: 'p1',
      startFrame: 30,
      endFrame: null,
      label: 'Press',
      category: 'Phase A',
      subcategory: null,
      qualifiers: [],
    } as any

    const editEnd = async (container: HTMLElement) => {
      const user = userEvent.setup()
      await user.dblClick(container.querySelector('[data-annotation-id="1"]')!)
      await user.click(await screen.findByRole('button', { name: 'Edit' }))
      fireEvent.change(screen.getByLabelText('End Frame'), {
        target: { value: '150' },
      })
      await user.click(screen.getByRole('button', { name: 'Save Frames' }))
    }

    beforeEach(() => {
      usePlaybackStore.setState({ totalFrames: 3000 })
      useProjectStore.setState({
        currentProject: { id: 'p1', projectDir: '/tmp/project' } as any,
      })
      useAnnotationStore.setState({ annotations: [point] })
      useCodeWindowStore.setState({
        pendingButtonId: 'press',
        pendingAnnotationId: '1',
      })
    })

    it('shows the range in the preview and the row, and ends the recording', async () => {
      vi.spyOn(commands, 'updateAnnotation').mockResolvedValue({
        status: 'ok',
        data: { ...point, endFrame: 150 },
      })
      const { container } = render(<TimelinePanel />)
      await editEnd(container)

      const dialog = await screen.findByRole('dialog')
      await waitFor(() => expect(dialog).toHaveTextContent('End Frame:150'))
      expect(dialog).toHaveTextContent('Duration:4.00s')
      // 4 s at 20 px/s.
      expect(
        container.querySelector<HTMLElement>('[data-annotation-id="1"]')!.style
          .width
      ).toBe('80px')
      const code = useCodeWindowStore.getState()
      expect(code.pendingAnnotationId).toBeNull()
      expect(code.lastRecordedAnnotationId).toBe('1')
    })

    it('says so and keeps the editor open when saving fails', async () => {
      vi.spyOn(commands, 'updateAnnotation').mockResolvedValue({
        status: 'error',
        error: { type: 'Database', message: 'locked' } as any,
      })
      const failed = vi.spyOn(toast, 'error')
      const done = vi.spyOn(toast, 'success')
      const { container } = render(<TimelinePanel />)
      await editEnd(container)

      await waitFor(() => expect(failed).toHaveBeenCalled())
      expect(done).not.toHaveBeenCalled()
      expect(screen.getByLabelText('End Frame')).toHaveValue(150)
      expect(useCodeWindowStore.getState().pendingAnnotationId).toBe('1')
    })
  })

  it('adjusts zoom level', () => {
    usePlaybackStore.setState({ currentFrame: 30 })
    render(<TimelinePanel />)
    const left = () => parseFloat(screen.getByTestId('playhead').style.left)

    // One second in, at 20 px/s.
    expect(left()).toBeCloseTo(20)

    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))

    // 20 * 1.5 = 30
    expect(left()).toBeCloseTo(30)
  })

  it('places the playhead at the presentation time of a VFR frame', () => {
    usePlaybackStore.setState({
      currentFrame: 3,
      frameIndex: { fps: 25, count: 4, ptsMs: [0, 40, 100, 180] },
    })
    render(<TimelinePanel />)

    // 0.18 s at 20 px/s; frame / fps would put it at 2.4 px.
    const { left } = screen.getByTestId('playhead').style
    expect(parseFloat(left)).toBeCloseTo(3.6)
  })

  it('names the Category grouping without a switch for category + label schemes', () => {
    useCodeWindowStore.setState({
      layout: {
        version: '1.0',
        buttons: [
          {
            id: 'flat-tag',
            label: 'Test Clip',
            color: '#123456',
            x: 0,
            y: 0,
            width: 10,
            height: 10,
            category: 'Phase A',
            subcategory: null,
            parentId: null,
            shortcut: null,
            zIndex: 0,
          },
        ],
      },
    })

    render(<TimelinePanel />)

    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Group tracks by' })).toBeNull()
    expect(screen.getByText('Category')).toBeInTheDocument()
    expect(screen.getByText('Phase A')).toBeInTheDocument()
  })

  it('does not infer a hierarchy from text headings', () => {
    useCodeWindowStore.setState({
      layout: {
        version: '1.0',
        buttons: [
          {
            id: 'heading',
            label: 'Build up',
            color: '#123456',
            x: 0,
            y: 0,
            width: 10,
            height: 10,
            category: 'Phase A',
            subcategory: 'Build up',
            parentId: null,
            shortcut: null,
            zIndex: 0,
            buttonType: 'text',
          },
        ],
      },
    })

    render(<TimelinePanel />)

    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Group tracks by' })).toBeNull()
  })

  it('switches only the rendered track dimension for a three-level scheme', async () => {
    const user = userEvent.setup()
    useProjectStore.setState({ currentProject: { id: 'p1' } as any })
    useUIStore.setState({ timelineGroupingModes: {} })
    useAnnotationStore.setState({
      annotations: [
        {
          id: '1',
          projectId: 'p1',
          startFrame: 0,
          endFrame: 60,
          label: 'Test Clip',
          category: 'Phase A',
          subcategory: 'Build up',
          qualifiers: [],
        } as any,
      ],
    })
    useCodeWindowStore.setState({
      layout: {
        version: '1.0',
        buttons: [
          {
            id: 'tag',
            label: 'Test Clip',
            color: '#123456',
            x: 0,
            y: 0,
            width: 10,
            height: 10,
            category: 'Phase A',
            subcategory: 'Build up',
            parentId: null,
            shortcut: null,
            zIndex: 0,
          },
        ],
      },
    })

    render(<TimelinePanel />)

    expect(
      screen.getByRole('button', { name: 'Group tracks by' })
    ).toHaveTextContent('Category')
    expect(screen.getByText('Phase A')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Group tracks by' }))

    expect(
      screen.getByRole('button', { name: 'Group tracks by' })
    ).toHaveTextContent('Subcategory')
    expect(screen.getByText('Build up')).toBeInTheDocument()
    expect(screen.queryByText('Phase A')).toBeNull()
    expect(screen.getByText('Test Clip')).toBeInTheDocument()
    useProjectStore.setState({ currentProject: null })
  })

  it('keeps the grouping of annotations filed by subcategory under a flat layout, per project', async () => {
    const user = userEvent.setup()
    useProjectStore.setState({ currentProject: { id: 'p1' } as any })
    useUIStore.setState({ timelineGroupingModes: {} })
    useAnnotationStore.setState({
      annotations: [
        {
          id: '1',
          projectId: 'p1',
          startFrame: 0,
          endFrame: 60,
          label: 'Test Clip',
          category: 'Phase A',
          subcategory: 'Build up',
          qualifiers: [],
        } as any,
      ],
    })
    // A flat layout, loaded after the annotations were coded with another.
    useCodeWindowStore.setState({
      layout: {
        version: '1.0',
        buttons: [
          {
            id: 'flat-tag',
            label: 'Pass',
            color: '#123456',
            x: 0,
            y: 0,
            width: 10,
            height: 10,
            category: 'Pass',
            subcategory: null,
            parentId: null,
            shortcut: null,
            zIndex: 0,
          },
        ],
      },
    })

    const { unmount } = render(<TimelinePanel />)
    await user.click(screen.getByRole('button', { name: 'Group tracks by' }))
    expect(screen.getByText('Build up')).toBeInTheDocument()
    expect(useUIStore.getState().timelineGroupingModes).toEqual({
      p1: 'subcategory',
    })
    unmount()

    // The project keeps its choice when the Timeline is shown again.
    render(<TimelinePanel />)
    expect(
      screen.getByRole('button', { name: 'Group tracks by' })
    ).toHaveTextContent('Subcategory')
    expect(screen.queryByText('Phase A')).toBeNull()
    useProjectStore.setState({ currentProject: null })
  })

  // An annotation of a coder, of a team or none; FIFA's as the import files
  // them: the kind is the scheme version.
  const teamAnnotation = (id: string, fields: Record<string, unknown>) =>
    ({
      id,
      projectId: 'project-1',
      startFrame: 0,
      endFrame: 60,
      subcategory: null,
      coderId: 'user',
      schemeVersion: 'v1',
      team: null,
      qualifiers: [],
      ...fields,
      label: fields.label ?? fields.category,
    }) as any
  const fifaAnnotation = (
    id: string,
    kind: 'phase' | 'event' | 'player',
    team: 'home' | 'away' | null,
    category: string,
    subcategory: string | null = null
  ) =>
    teamAnnotation(id, {
      category,
      subcategory,
      label: kind === 'event' ? category : '',
      coderId: 'FIFA',
      schemeVersion: `FIFA-${kind}-v2`,
      team,
    })
  const ownLayout = {
    version: '1.0',
    buttons: [
      {
        id: 'tag',
        label: 'Own phase',
        color: '#123456',
        x: 0,
        y: 0,
        width: 10,
        height: 10,
        category: 'Own phase',
        subcategory: 'Build up',
        parentId: null,
        shortcut: null,
        zIndex: 0,
      },
    ],
  }

  it('filters rows by source and every annotation by team, beside the grouping', async () => {
    const user = userEvent.setup()
    useProjectStore.setState({
      currentProject: { id: 'project-1' } as any,
    })
    useUIStore.setState({ timelineFilters: {}, timelineGroupingModes: {} })
    useTrackingStore.setState({
      providerAnalysis: {
        ...mockAnalysis,
        teams: [{ teamId: 'home', side: 'Home', name: 'Home FC' }],
        players: [],
        periodStarts: [],
        events: [],
      },
    })
    useAnnotationStore.setState({
      annotations: [
        fifaAnnotation('phase-a', 'phase', 'home', 'In Possession', 'BUILD UP'),
        fifaAnnotation(
          'phase-b',
          'phase',
          'away',
          'Out of Possession',
          'PRESS'
        ),
        fifaAnnotation('player', 'player', 'home', 'Home FC', '10 Ana Lopez'),
        fifaAnnotation('event', 'event', null, 'KICK OFF'),
        fifaAnnotation('throw-a', 'event', 'home', 'THROW IN'),
        fifaAnnotation('throw-b', 'event', 'away', 'THROW IN'),
        // Yours: one of the away team, one of no team.
        teamAnnotation('mine', {
          category: 'Own phase',
          subcategory: 'Build up',
          team: 'away',
        }),
        teamAnnotation('free', {
          category: 'Own phase',
          subcategory: 'Build up',
        }),
      ],
    })
    // A three-level scheme, whose grouping the row control switches.
    useCodeWindowStore.setState({ layout: ownLayout as any })

    const { container } = render(<TimelinePanel />)
    const clip = (id: string) =>
      container.querySelector<HTMLElement>(`[data-annotation-id="${id}"]`)
    const shown = () =>
      [
        'phase-a',
        'phase-b',
        'player',
        'event',
        'throw-a',
        'throw-b',
        'mine',
        'free',
      ].filter(id => clip(id))
    const source = (name: string) => screen.getByRole('button', { name })
    const team = () => screen.getByRole('combobox', { name: 'Team' })
    const rowLabels = (anyRow: string) =>
      [...screen.getByTitle(anyRow).parentElement!.children].map(
        row => row.textContent
      )

    // Yours and the phases of both teams to begin with, a row for each phase.
    expect(shown()).toEqual(['phase-a', 'phase-b', 'mine', 'free'])
    // The other rows first, then the phases in FIFA order.
    expect(rowLabels('BUILD UP')).toEqual(['Own phase', 'BUILD UP', 'PRESS'])
    // With both teams shown, a clip with a team takes its team's color,
    // yours too; one without keeps its tag's.
    expect(clip('phase-a')).toHaveStyle({ backgroundColor: '#EF4444' })
    expect(clip('phase-b')).toHaveStyle({ backgroundColor: '#3B82F6' })
    expect(clip('mine')).toHaveStyle({ backgroundColor: '#3B82F6' })
    expect(clip('free')).not.toHaveStyle({ backgroundColor: '#3B82F6' })
    // A row may hold both teams: a clip's tooltip names its team first, by
    // the dataset's name when it has one.
    expect(clip('phase-a')?.title).toMatch(/^Home \(Home FC\) · BUILD UP \(/)
    expect(clip('phase-b')?.title).toMatch(/^Away · PRESS \(/)
    expect(clip('free')?.title).toMatch(/^Build up \(/)

    await user.click(screen.getByRole('button', { name: 'Find and filter' }))
    expect(
      [...team().querySelectorAll('option')].map(option => option.textContent)
    ).toEqual(['Both teams', 'Home (Home FC)', 'Away'])

    await user.selectOptions(team(), 'home')
    // Yours of the away team go too; those without a team stay.
    expect(shown()).toEqual(['phase-a', 'free'])
    expect(clip('phase-a')).not.toHaveStyle({ backgroundColor: '#EF4444' })
    await user.click(source('FIFA players'))
    expect(shown()).toEqual(['phase-a', 'player', 'free'])
    // An event without a team shows whichever team is chosen.
    await user.click(source('FIFA events'))
    await user.click(source('FIFA phases'))
    await user.click(source('FIFA players'))
    expect(shown()).toEqual(['event', 'throw-a', 'free'])
    expect(useUIStore.getState().timelineFilters['project-1']).toMatchObject({
      sources: [null, 'event'],
      team: 'home',
    })

    // Both teams' events of a type share a row.
    await user.selectOptions(team(), '')
    await user.keyboard('{Escape}')
    expect(rowLabels('KICK OFF')).toEqual(['Own phase', 'KICK OFF', 'THROW IN'])
    expect(clip('throw-b')).toBeInTheDocument()
    // Beside FIFA's rows, the switch groups mine by subcategory, per project.
    await user.click(screen.getByRole('button', { name: 'Group tracks by' }))
    expect(rowLabels('KICK OFF')).toEqual(['Build up', 'KICK OFF', 'THROW IN'])
    expect(useUIStore.getState().timelineGroupingModes['project-1']).toBe(
      'subcategory'
    )

    useProjectStore.setState({ currentProject: null })
    useTrackingStore.setState({ providerAnalysis: null })
  })

  it('offers the team choice, and no source, when only your annotations have teams', async () => {
    const user = userEvent.setup()
    useProjectStore.setState({
      currentProject: { id: 'project-1' } as any,
    })
    useUIStore.setState({ timelineFilters: {}, timelineGroupingModes: {} })
    useCodeWindowStore.setState({ layout: ownLayout as any })
    useAnnotationStore.setState({
      annotations: [
        teamAnnotation('home', { category: 'Own phase', team: 'home' }),
        teamAnnotation('away', { category: 'Own phase', team: 'away' }),
      ],
    })
    const { container } = render(<TimelinePanel />)
    expect(
      screen.getByRole('button', { name: 'Group tracks by' })
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Find and filter' }))
    expect(screen.queryByRole('group', { name: 'Sources' })).toBeNull()
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Team' }),
      'away'
    )
    expect(container.querySelector('[data-annotation-id="home"]')).toBeNull()
    expect(
      container.querySelector('[data-annotation-id="away"]')
    ).toBeInTheDocument()
    expect(useUIStore.getState().timelineFilters['project-1']?.team).toBe(
      'away'
    )
    useProjectStore.setState({ currentProject: null })
  })

  it('shows FIFA annotations of the old format as plain rows, with a hint', () => {
    useProjectStore.setState({
      currentProject: { id: 'project-1' } as any,
    })
    useUIStore.setState({ timelineFilters: {}, timelineGroupingModes: {} })
    useCodeWindowStore.setState({ layout: null })
    useAnnotationStore.setState({
      annotations: [
        teamAnnotation('old', {
          category: 'XA_THROW IN',
          coderId: 'FIFA',
          schemeVersion: 'FIFA-timeline-v1',
        }),
      ],
    })
    render(<TimelinePanel />)
    expect(screen.getByTitle('XA_THROW IN')).toBeInTheDocument()
    expect(
      screen.getByRole('img', { name: /old import format/ })
    ).toBeInTheDocument()
    useProjectStore.setState({ currentProject: null })
  })
})
