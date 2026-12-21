import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TimelinePanel } from './TimelinePanel'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore } from '@/shared/stores/uiStore'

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
    useAnnotationStore.setState({
      annotations: [
        {
          id: '1',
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

  it('adjusts zoom level', () => {
    render(<TimelinePanel />)

    // Initial zoom 20px/s
    expect(screen.getByText('20px/s')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))

    // 20 * 1.5 = 30
    expect(screen.getByText('30px/s')).toBeDefined()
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

  it('filters FIFA rows by kind and team in place of the grouping selector', async () => {
    const user = userEvent.setup()
    // A FIFA annotation's label is its row's name; a phase is filed under its
    // possession with the phase as subcategory, any other row under its name.
    const annotation = (
      id: string,
      label: string,
      coderId: string,
      category = label,
      subcategory: string | null = null
    ) =>
      ({
        id,
        projectId: 'project-1',
        startFrame: 0,
        endFrame: 60,
        label,
        category,
        subcategory,
        coderId,
        qualifiers: [],
      }) as any
    useProjectStore.setState({
      currentProject: { id: 'project-1' } as any,
    })
    useUIStore.setState({ timelineFifaFilters: {}, timelineGroupingModes: {} })
    // The roster puts the player of AAA's row in the home team.
    useTrackingStore.setState({
      providerAnalysis: {
        teams: [{ teamId: 'home', side: 'Home', name: 'Home FC' }],
        players: [
          {
            playerId: 'h10',
            teamId: 'home',
            side: 'Home',
            name: 'Ana Lopez',
            jersey: 10,
          },
        ],
        periodStarts: [],
        events: [],
      },
    })
    useAnnotationStore.setState({
      annotations: [
        annotation(
          'phase-a',
          'AAA_BUILD UP',
          'FIFA',
          'In Possession',
          'BUILD UP'
        ),
        annotation(
          'phase-b',
          'BBB_PRESS',
          'FIFA',
          'Out of Possession',
          'PRESS'
        ),
        annotation('player', 'AAA_10 Ana', 'FIFA'),
        annotation('event', 'KICK OFF', 'FIFA'),
        annotation('throw-a', 'AAA_THROW IN', 'FIFA'),
        annotation('throw-b', 'BBB_THROW IN', 'FIFA'),
        annotation('mine', 'Own phase', 'user', 'Own phase', 'Build up'),
      ],
    })
    // A three-level scheme, whose grouping selector the filter replaces.
    useCodeWindowStore.setState({
      layout: {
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
      },
    })

    const { container } = render(<TimelinePanel />)
    const tracks = () =>
      [
        'AAA_BUILD UP',
        'BBB_PRESS',
        'AAA_10 Ana',
        'KICK OFF',
        'Own phase',
      ].filter(name => screen.queryAllByText(name).length > 0)
    const team = screen.getByRole('combobox', { name: 'Team' })
    const kind = (name: string) => screen.getByRole('button', { name })

    expect(screen.queryByRole('button', { name: 'Group tracks by' })).toBeNull()
    // Phases of both teams to begin with, a row for each phase; other
    // coders' rows always show.
    expect(tracks()).toEqual(['AAA_BUILD UP', 'BBB_PRESS', 'Own phase'])
    // Other coders' rows first, then the phases in FIFA order.
    const rowNames = () =>
      [...screen.getByText('BUILD UP').parentElement!.children].map(
        row => row.textContent
      )
    expect(rowNames()).toEqual(['Own phase', 'BUILD UP', 'PRESS'])
    expect(kind('Phases')).toHaveAttribute('aria-pressed', 'true')
    // With both teams shown, a FIFA clip takes its team's color where the
    // roster places the team code.
    const clip = (id: string) =>
      container.querySelector(`[data-annotation-id="${id}"]`)
    expect(clip('phase-a')).toHaveStyle({ backgroundColor: '#EF4444' })
    expect(clip('phase-b')).not.toHaveStyle({ backgroundColor: '#3B82F6' })
    // A FIFA row holds both teams: a clip's tooltip names its team, as the
    // team list does.
    expect(clip('phase-a')?.getAttribute('title')).toMatch(/^Home \(Home FC\) /)
    expect(clip('phase-b')?.getAttribute('title')).toMatch(/^BBB /)
    expect(
      screen.getAllByRole('option').map(option => option.textContent)
    ).toEqual(['Home (Home FC)', 'BBB', 'Both teams'])

    await user.selectOptions(team, 'AAA')
    expect(tracks()).toEqual(['AAA_BUILD UP', 'Own phase'])
    expect(clip('phase-a')).not.toHaveStyle({ backgroundColor: '#EF4444' })
    await user.click(kind('Players'))
    expect(tracks()).toEqual(['AAA_10 Ana', 'Own phase'])
    // A row without a team code shows whichever team is chosen.
    await user.click(kind('Events'))
    expect(tracks()).toEqual(['KICK OFF', 'Own phase'])
    expect(useUIStore.getState().timelineFifaFilters['project-1']).toEqual({
      kind: 'event',
      team: 'AAA',
    })

    // Both teams' events of a type share a row named without the team code.
    const rowLabels = (anyRow: string) =>
      [...screen.getByTitle(anyRow).parentElement!.children].map(
        row => row.textContent
      )
    await user.selectOptions(team, 'all')
    expect(rowLabels('KICK OFF')).toEqual(['Own phase', 'KICK OFF', 'THROW IN'])
    // Beside FIFA's rows, a switch groups my rows by subcategory, per project.
    const ownSwitch = screen.getByRole('button', {
      name: 'Group my annotations by subcategory',
    })
    expect(ownSwitch).toHaveAttribute('aria-pressed', 'false')
    await user.click(ownSwitch)
    expect(ownSwitch).toHaveAttribute('aria-pressed', 'true')
    expect(rowLabels('KICK OFF')).toEqual(['Build up', 'KICK OFF', 'THROW IN'])
    expect(useUIStore.getState().timelineGroupingModes['project-1']).toBe(
      'subcategory'
    )

    useProjectStore.setState({ currentProject: null })
    useTrackingStore.setState({ providerAnalysis: null })
  })
})
