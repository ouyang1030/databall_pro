import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Annotation, FrameIndex, Project } from '@/lib/bindings'
import { TimelinePanel } from './TimelinePanel'
import { TimelineRuler } from './TimelineRuler'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { useUIStore } from '@/shared/stores/uiStore'
import * as overlapUtils from '../utils/detectAnnotationOverlaps'

function annotation(
  id: string,
  category: string,
  startFrame: number,
  endFrame: number | null
): Annotation {
  return {
    id,
    projectId: 'p1',
    category,
    subcategory: 'Phase',
    label: id,
    startFrame,
    endFrame,
    coderId: 'user',
    schemeVersion: '1',
    notes: null,
    qualifiers: [],
    team: null,
    clipPath: null,
    createdAt: '',
    updatedAt: '',
  }
}
const annotations = [
  annotation('Attack clip', 'Attack', 100, 200),
  annotation('Defence clip', 'Defence', 150, 250),
]
const seek = vi.fn()
const markers = (container: HTMLElement) =>
  container.querySelectorAll('[data-overlap-start]')
const enable = () =>
  fireEvent.click(screen.getByRole('button', { name: /^Overlap detection$/ }))
const openMarker = () =>
  fireEvent.click(
    screen.getByRole('button', { name: /^Overlap .*Frames 150–200/ })
  )

describe('Timeline overlap inspection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useProjectStore.setState({
      currentProject: {
        id: 'p1',
        projectDir: '/tmp/project',
        lastVideoTime: 0,
      } as Project,
    })
    usePlaybackStore.setState({
      duration: 100,
      isVideoLoaded: true,
      currentFrame: 0,
      frameIndex: null,
      seekToFrame: seek,
    })
    useAnnotationStore.setState({ annotations, selectedAnnotationId: null })
    useAnnotationRetagStore.setState({
      session: null,
      lastSaved: null,
      error: null,
    })
    useCodeWindowStore.setState({ layout: null, isEditMode: false })
    useUIStore.setState({ timelineGroupingModes: {} })
  })

  it('starts off, detects across rows, seeks once and selects an annotation', () => {
    const { container } = render(<TimelinePanel />)
    expect(markers(container)).toHaveLength(0)
    enable()
    expect(markers(container)).toHaveLength(1)
    openMarker()
    expect(seek).toHaveBeenCalledExactlyOnceWith(150)
    const dialog = screen.getByRole('dialog', { name: 'Annotations involved' })
    fireEvent.click(
      within(dialog).getByRole('button', {
        name: /Defence \/ Phase \/ Defence clip/,
      })
    )
    expect(useAnnotationStore.getState().selectedAnnotationId).toBe(
      'Defence clip'
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.click(
      screen.getByRole('button', { name: /^Overlap detection · / })
    )
    expect(markers(container)).toHaveLength(0)
  })

  it('refreshes after saved changes and restored snapshots, closes removed details', () => {
    const { container } = render(<TimelinePanel />)
    enable()
    openMarker()
    act(() =>
      useAnnotationStore.setState({
        annotations: [annotations[0]!, { ...annotations[1]!, startFrame: 200 }],
      })
    )
    expect(markers(container)).toHaveLength(0)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    act(() => useAnnotationStore.setState({ annotations }))
    expect(markers(container)).toHaveLength(1)
    act(() => useAnnotationStore.setState({ annotations: [annotations[0]!] }))
    expect(markers(container)).toHaveLength(0)
  })

  it('does not revive the enabled state when returning to a previous project', () => {
    const { container } = render(<TimelinePanel />)
    enable()
    openMarker()
    act(() => useProjectStore.setState({ currentProject: null }))
    expect(markers(container)).toHaveLength(0)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /Overlap detection/ })
    ).not.toBeInTheDocument()
    act(() =>
      useProjectStore.setState({
        currentProject: { id: 'p1', projectDir: '/tmp/project' } as Project,
      })
    )
    expect(markers(container)).toHaveLength(0)
  })

  it('ignores stale annotations from other projects and null-ended recordings', () => {
    useAnnotationStore.setState({
      annotations: [
        annotations[0]!,
        { ...annotations[1]!, projectId: 'p2' },
        annotation('Recording', 'Defence', 150, null),
      ],
    })
    const { container } = render(<TimelinePanel />)
    enable()
    expect(markers(container)).toHaveLength(0)
    act(() => useAnnotationStore.setState({ annotations }))
    expect(markers(container)).toHaveLength(1)
  })

  it('shows the region count on the toggle and a ruler-style clock with duration', () => {
    const { container } = render(<TimelinePanel />)
    expect(container.querySelector('[data-overlap-count]')).toBeNull()
    enable()
    expect(container.querySelector('[data-overlap-count]')).toHaveTextContent(
      '1'
    )
    expect(
      screen.getByRole('button', {
        name: 'Overlap 0:05.000–0:06.667 (1.667 s) · Frames 150–200',
      })
    ).toBeInTheDocument()
    act(() => useAnnotationStore.setState({ annotations: [annotations[0]!] }))
    expect(container.querySelector('[data-overlap-count]')).toHaveTextContent(
      '0'
    )
    expect(
      screen.getByRole('button', { name: /^Overlap detection · No overlaps/ })
    ).toBeInTheDocument()
  })

  it('cycles through overlap regions from the badge, wrapping to the first', () => {
    useAnnotationStore.setState({
      annotations: [
        annotation('Base', 'Attack', 0, 1000),
        annotation('B', 'Defence', 100, 200),
        annotation('C', 'Defence', 500, 600),
      ],
    })
    usePlaybackStore.setState({ currentFrame: 100 })
    render(<TimelinePanel />)
    enable()
    const next = screen.getByRole('button', { name: 'Jump to next overlap' })
    fireEvent.click(next)
    expect(seek).toHaveBeenLastCalledWith(500)
    act(() => usePlaybackStore.setState({ currentFrame: 500 }))
    fireEvent.click(next)
    expect(seek).toHaveBeenLastCalledWith(100)
    expect(
      screen.getByRole('button', { name: /^Overlap detection · / })
    ).toBeInTheDocument()
  })

  it('hides the toggle while the project has no annotations', () => {
    useAnnotationStore.setState({ annotations: [] })
    render(<TimelinePanel />)
    expect(
      screen.queryByRole('button', { name: /Overlap detection/ })
    ).not.toBeInTheDocument()
    act(() => useAnnotationStore.setState({ annotations }))
    expect(
      screen.getByRole('button', { name: /^Overlap detection$/ })
    ).toBeInTheDocument()
  })

  it('keeps tick labels in place when detection is toggled', () => {
    const { container } = render(<TimelinePanel />)
    const tick = () => container.querySelector('.border-divider-strong span')!
    const before = tick().className
    enable()
    expect(tick().className).toBe(before)
  })

  it('does not seek the ruler when the hover details are pressed', async () => {
    render(<TimelinePanel />)
    enable()
    act(() => screen.getByRole('button', { name: /^Overlap .*Frames/ }).focus())
    await screen.findByRole('tooltip')
    fireEvent.mouseDown(
      document.querySelector('[data-slot="tooltip-content"]')!,
      { button: 0, clientX: 500 }
    )
    expect(seek).not.toHaveBeenCalled()
  })

  it('supports keyboard activation and Escape', async () => {
    const user = userEvent.setup()
    render(<TimelinePanel />)
    enable()
    act(() => screen.getByRole('button', { name: /^Overlap .*Frames/ }).focus())
    await user.keyboard('{Enter}')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('uses source PTS and rescales the marker on zoom', () => {
    useAnnotationStore.setState({
      annotations: [
        annotation('A', 'Attack', 0, 3),
        annotation('B', 'Defence', 1, 4),
      ],
    })
    usePlaybackStore.setState({
      frameIndex: { ptsMs: [0, 1000, 1200, 4000, 5000], fps: 30 } as FrameIndex,
    })
    const { container } = render(<TimelinePanel />)
    enable()
    const marker = markers(container)[0] as HTMLElement
    expect(marker.style.width).toBe('60px')
    expect(marker.parentElement!.style.left).toBe('20px')
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(marker.style.width).toBe('90px')
    expect(marker.parentElement!.style.left).toBe('30px')
  })

  it('keeps close short overlaps individually reachable', () => {
    useAnnotationStore.setState({
      annotations: [
        annotation('Base', 'Attack', 0, 100),
        annotation('B', 'Defence', 1, 2),
        annotation('C', 'Defence', 3, 4),
      ],
    })
    render(<TimelinePanel />)
    enable()
    fireEvent.click(
      screen.getByRole('button', { name: /^Overlap .*Frames 1–2.*Frames 3–4/ })
    )
    expect(seek).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog')
    fireEvent.click(
      within(dialog).getByRole('button', { name: /^Overlap .*Frames 3–4/ })
    )
    expect(seek).toHaveBeenCalledExactlyOnceWith(3)
  })

  it('uses ruler content coordinates after scrolling, not a child offset', () => {
    const { container } = render(
      <TimelineRuler duration={100} zoomLevel={20}>
        <span>Child</span>
      </TimelineRuler>
    )
    vi.spyOn(
      container.firstElementChild!,
      'getBoundingClientRect'
    ).mockReturnValue({ left: -100 } as DOMRect)
    fireEvent.mouseDown(screen.getByText('Child'), { button: 0, clientX: 100 })
    expect(seek).toHaveBeenCalledExactlyOnceWith(300)
  })

  it('keeps grouping presentation-only and does not sort again during playback', () => {
    const detect = vi.spyOn(overlapUtils, 'detectSourceOverlaps')
    useCodeWindowStore.setState({
      layout: {
        version: '1',
        buttons: [
          {
            id: 'tag',
            category: 'Attack',
            subcategory: 'Phase',
            label: 'Tag',
            color: '#123456',
            x: 0,
            y: 0,
            width: 10,
            height: 10,
            parentId: null,
            shortcut: null,
            zIndex: 0,
          },
        ],
      },
    })
    const { container } = render(<TimelinePanel />)
    expect(detect).not.toHaveBeenCalled()
    enable()
    const count = detect.mock.calls.length
    for (let frame = 1; frame <= 10; frame++) {
      act(() => usePlaybackStore.setState({ currentFrame: frame }))
    }
    fireEvent.click(screen.getByRole('button', { name: 'Group tracks by' }))
    expect(detect).toHaveBeenCalledTimes(count)
    expect(markers(container)).toHaveLength(1)
    openMarker()
    expect(
      within(screen.getByRole('dialog')).getAllByText('Row: Phase')
    ).toHaveLength(2)
    detect.mockRestore()
  })

  it('preserves retag locks and refreshes details only after a saved retag', () => {
    const originalTag = {
      category: 'Attack',
      subcategory: 'Phase',
      label: 'Attack clip',
    }
    const draftTag = {
      category: 'New row',
      subcategory: 'New phase',
      label: 'New label',
    }
    useAnnotationRetagStore.setState({
      session: {
        id: 'session',
        projectId: 'p1',
        projectDir: '/tmp/project',
        annotationId: 'Attack clip',
        originalTag,
        draftTag,
        draftButtonId: 'new',
        originalTeam: null,
        draftTeam: null,
        phase: 'choosing',
      },
    })
    const { container } = render(<TimelinePanel />)
    enable()
    const toolbarButtons = [...container.querySelectorAll('button')]
    const toggle = screen.getByRole('button', { name: /^Overlap detection · / })
    // Order: change tag · overlap toggle · count badge
    expect(
      toolbarButtons[toolbarButtons.findIndex(button => button === toggle) - 1]
    ).toHaveAccessibleName('Save tag change')
    openMarker()
    expect(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: /Defence \/ Phase/,
      })
    ).toBeDisabled()
    expect(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: /Attack \/ Phase/,
      })
    ).toBeEnabled()
    act(() => {
      useAnnotationRetagStore.setState({ session: null })
      useAnnotationStore.setState({
        annotations: [{ ...annotations[0]!, ...draftTag }, annotations[1]!],
      })
    })
    expect(markers(container)).toHaveLength(1)
    expect(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: /New row \/ New phase \/ New label/,
      })
    ).toBeEnabled()
  })
})
