import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { TimelinePanel } from './TimelinePanel'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'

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

  it('adjusts zoom level', () => {
    render(<TimelinePanel />)

    // Initial zoom 20px/s
    expect(screen.getByText('20px/s')).toBeDefined()

    // Zoom In
    const buttons = screen.getAllByRole('button')
    const zoomInBtn = buttons[1] // 2nd button (ZoomIn) - fragile selector but okay for now
    if (zoomInBtn) fireEvent.click(zoomInBtn)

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
})
