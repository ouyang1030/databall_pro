import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TimelinePanel } from './TimelinePanel'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useProjectStore } from '@/shared/stores/projectStore'

// Mock sub-components if needed, but integration test with them is better for layout checks
// However, ResizeObserver often fails in JSDOM.
// TimelineRuler / Playhead are simple enough.
// Canvas in Ruler might need mocking if it uses 2d context extensively,
// but TimelineRuler.tsx uses divs currently (based on previous read).
// Wait, TimelineRuler.tsx was "Component responsible for displaying time markers...".
// Let's assume it renders DOM elements.

describe('TimelinePanel', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    usePlaybackStore.setState({
      duration: 100,
      isVideoLoaded: true,
      currentFrame: 0,
      fps: 30,
    })
    useAnnotationStore.setState({
      annotations: [
        {
          id: '1',
          startFrame: 0,
          endFrame: 60, // Ensure width > 20px (at 20px/s, 2s = 40px)
          label: 'Test Clip',
          category: 'Phase A',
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

    // Zoom In
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))

    // 20 * 1.5 = 30
    expect(screen.getByText('30px/s')).toBeDefined()
  })

  it('renders playhead', () => {
    // Playhead is usually a div with specific styling.
    // It might differ by test id if available.
    // Let's assume Playhead component renders something identifiable?
    // Based on previous code: specific border styling.
    // Just ensuring no crash is good start.
    render(<TimelinePanel />)
  })

  it('keeps the grouping header blank for category + label schemes', () => {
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
  })

  it('switches only the rendered track dimension for a three-level scheme', async () => {
    const user = userEvent.setup()
    useAnnotationStore.setState({
      annotations: [
        {
          id: '1',
          startFrame: 0,
          endFrame: 60,
          label: 'Test Clip',
          category: 'Phase A',
          subcategory: 'Build up',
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
  })
})
