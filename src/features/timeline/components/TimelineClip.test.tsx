import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { TimelineClip } from './TimelineClip'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { commands, type Annotation } from '@/lib/bindings'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { useUndoStore } from '@/shared/stores/undoStore'
import { toast } from 'sonner'

vi.mock('@/lib/bindings', () => ({
  commands: { updateAnnotation: vi.fn(), restoreAnnotation: vi.fn() },
}))

const realUpdateAnnotation = useAnnotationStore.getState().updateAnnotation

// JSDOM doesn't implement pointer-capture; the methods need to exist for
// our handlers not to throw. No-op stubs are sufficient — pointer events
// still propagate correctly without real capture in this environment.
beforeEach(() => {
  if (!HTMLElement.prototype.setPointerCapture) {
    HTMLElement.prototype.setPointerCapture = vi.fn()
  }
  if (!HTMLElement.prototype.releasePointerCapture) {
    HTMLElement.prototype.releasePointerCapture = vi.fn()
  }
})

const baseAnnotation: Annotation = {
  id: 'a1',
  projectId: 'p1',
  category: 'Phase A',
  subcategory: null,
  label: 'Test',
  startFrame: 100,
  endFrame: 200,
  coderId: 'me',
  schemeVersion: 'v1',
  notes: null,
  qualifiers: [],
  team: null,
  clipPath: null,
  createdAt: '',
  updatedAt: '',
} as Annotation

describe('TimelineClip drag interactions', () => {
  let updateSpy: ReturnType<typeof vi.fn>
  let selectSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    updateSpy = vi.fn().mockResolvedValue(baseAnnotation)
    useAnnotationRetagStore.setState({ session: null, lastSaved: null })
    useUndoStore.getState().clear()
    useCodeWindowStore.setState({ layout: null })
    selectSpy = vi.fn()
    useAnnotationStore.setState({
      annotations: [baseAnnotation],
      selectedAnnotationId: null,
      updateAnnotation: updateSpy,
      selectAnnotation: selectSpy,
    } as any)
    useProjectStore.setState({
      currentProject: {
        id: 'p1',
        projectDir: '/tmp/project',
        name: 'Test',
      } as any,
    })
    usePlaybackStore.getState().reset()
  })

  afterEach(() => {
    useAnnotationStore.setState({ updateAnnotation: realUpdateAnnotation })
    vi.restoreAllMocks()
  })

  function renderClip(annotation: Annotation = baseAnnotation) {
    return render(<TimelineClip annotation={annotation} zoomLevel={20} />)
  }

  function getClip(label: string): HTMLElement {
    const clip = screen.getByText(label).closest<HTMLElement>('[title]')
    if (!clip) throw new Error(`Expected Timeline clip for ${label}`)
    return clip
  }

  it('selects on pointerdown without committing on a no-movement click', () => {
    renderClip()
    const clip = getClip('Test')

    fireEvent.pointerDown(clip, { button: 0, clientX: 50, clientY: 5 })
    fireEvent.pointerUp(clip, { button: 0, clientX: 50, clientY: 5 })

    expect(selectSpy).toHaveBeenCalledWith('a1')
    expect(updateSpy).not.toHaveBeenCalled()
  })

  it('commits a shifted startFrame/endFrame when the body is dragged', async () => {
    renderClip()
    const clip = getClip('Test')

    // Mock the bounding rect so the offset-to-edge logic puts us in the
    // body, not on an edge handle. (At zoom 20px/s, 100 frames @ 30fps =
    // ~66px wide; rect.left ~66 area body.)
    const rect = {
      left: 66,
      right: 132,
      width: 66,
      top: 0,
      bottom: 20,
      height: 20,
      x: 66,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect
    vi.spyOn(clip, 'getBoundingClientRect').mockReturnValue(rect)

    // Press 20px from the left edge (well past EDGE_HANDLE_PX=6) → 'move'.
    act(() => {
      fireEvent.pointerDown(clip, {
        button: 0,
        clientX: 66 + 20,
        clientY: 5,
        pointerId: 1,
      })
    })
    // Drag 40px right → 40px/20px-per-s * 30fps = 60-frame shift.
    act(() => {
      fireEvent.pointerMove(clip, {
        clientX: 66 + 20 + 40,
        clientY: 5,
        pointerId: 1,
      })
    })
    // Async `act`, so the save settling a microtask later is flushed too.
    await act(async () => {
      fireEvent.pointerUp(clip, {
        clientX: 66 + 20 + 40,
        clientY: 5,
        pointerId: 1,
      })
    })

    expect(updateSpy).toHaveBeenCalledTimes(1)
    expect(updateSpy).toHaveBeenCalledWith(
      '/tmp/project',
      expect.objectContaining({
        id: 'a1',
        projectId: 'p1',
        startFrame: 160,
        endFrame: 260,
        label: null,
        notes: null,
      })
    )
  })

  it('positions a clip from variable-rate presentation timestamps', () => {
    usePlaybackStore.getState().setFrameIndex({
      fps: 25,
      count: 4,
      ptsMs: [0, 40, 100, 180],
    })
    renderClip({ ...baseAnnotation, startFrame: 1, endFrame: 3 })

    expect(screen.getByTitle('(1–3)')).toHaveStyle({
      left: '0.8px',
      width: '2.8px',
    })
  })

  it('resizes only the end frame when the right edge is dragged', async () => {
    renderClip()
    const clip = getClip('Test')

    const rect = {
      left: 66,
      right: 132,
      width: 66,
      top: 0,
      bottom: 20,
      height: 20,
      x: 66,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect
    vi.spyOn(clip, 'getBoundingClientRect').mockReturnValue(rect)

    // Press 2px from the right edge → 'resize-right'.
    act(() => {
      fireEvent.pointerDown(clip, {
        button: 0,
        clientX: 130,
        clientY: 5,
        pointerId: 2,
      })
    })
    // Drag 30px right → 30px/20px-per-s * 30fps = 45-frame extension.
    act(() => {
      fireEvent.pointerMove(clip, { clientX: 160, clientY: 5, pointerId: 2 })
    })
    await act(async () => {
      fireEvent.pointerUp(clip, { clientX: 160, clientY: 5, pointerId: 2 })
    })

    expect(updateSpy).toHaveBeenCalledTimes(1)
    expect(updateSpy).toHaveBeenCalledWith(
      '/tmp/project',
      expect.objectContaining({
        startFrame: 100, // unchanged
        endFrame: 245,
      })
    )
  })

  it('clamps the move so startFrame never goes negative', async () => {
    renderClip()
    const clip = getClip('Test')

    const rect = {
      left: 66,
      right: 132,
      width: 66,
      top: 0,
      bottom: 20,
      height: 20,
      x: 66,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect
    vi.spyOn(clip, 'getBoundingClientRect').mockReturnValue(rect)

    // Press in the body.
    act(() => {
      fireEvent.pointerDown(clip, {
        button: 0,
        clientX: 100,
        clientY: 5,
        pointerId: 3,
      })
    })
    // Drag way to the left — startFrame would go to -210 (100 + (-310/20)*30).
    // Clamp shifts the whole window so start = 0 and end shifts by the
    // same correction (210 frames added back).
    act(() => {
      fireEvent.pointerMove(clip, { clientX: -210, clientY: 5, pointerId: 3 })
    })
    await act(async () => {
      fireEvent.pointerUp(clip, { clientX: -210, clientY: 5, pointerId: 3 })
    })

    expect(updateSpy).toHaveBeenCalledTimes(1)
    const call = updateSpy.mock.calls[0]
    if (!call) throw new Error('expected updateAnnotation call')
    expect(call[1].startFrame).toBe(0)
    expect(call[1].endFrame).toBeGreaterThan(0) // window preserved
  })

  it('correctly matches button color by category + label when duplicate labels exist across categories', () => {
    useCodeWindowStore.setState({
      layout: {
        version: '1.0',
        buttons: [
          {
            id: 'b1',
            category: 'Attacking',
            subcategory: null,
            label: 'Foul',
            color: '#FF0000',
            x: 0,
            y: 0,
            width: 10,
            height: 10,
            parentId: null,
            shortcut: null,
            zIndex: 1,
          },
          {
            id: 'b2',
            category: 'Defending',
            subcategory: null,
            label: 'Foul',
            color: '#0000FF',
            x: 10,
            y: 0,
            width: 10,
            height: 10,
            parentId: null,
            shortcut: null,
            zIndex: 1,
          },
        ],
      },
    })

    const defendingFoulAnnotation: Annotation = {
      ...baseAnnotation,
      id: 'a-defending',
      category: 'Defending',
      label: 'Foul',
    }

    renderClip(defendingFoulAnnotation)
    const clip = getClip('Foul')
    expect(clip).toHaveStyle({ backgroundColor: '#0000FF' })
  })

  it('shows only subcategory and frame range in Category tooltip', () => {
    const annotation = {
      ...baseAnnotation,
      subcategory: 'Low Block',
      label: '5-4-1',
    }

    render(
      <TimelineClip
        annotation={annotation}
        zoomLevel={20}
        groupingMode="category"
      />
    )

    const clip = screen.getByTitle('Low Block (100–200)')
    expect(clip).toHaveTextContent('5-4-1')
    expect(clip.title).not.toContain('5-4-1')
  })

  it('lists qualifiers on a second tooltip line', () => {
    const annotation = {
      ...baseAnnotation,
      subcategory: 'Low Block',
      qualifiers: [
        { group: 'Outcome', text: 'Won' },
        { group: null, text: 'Review' },
      ],
    }

    render(
      <TimelineClip
        annotation={annotation}
        zoomLevel={20}
        groupingMode="category"
      />
    )

    const clip = screen.getByTitle(/^Low Block \(100–200\)/)
    expect(clip.title).toBe('Low Block (100–200)\nOutcome: Won · Review')
  })

  it('shows only category and frame range in Subcategory tooltip', () => {
    const annotation = {
      ...baseAnnotation,
      category: 'Defending',
      subcategory: 'Low Block',
      label: '5-4-1',
    }

    render(
      <TimelineClip
        annotation={annotation}
        zoomLevel={20}
        groupingMode="subcategory"
      />
    )

    const clip = screen.getByTitle('Defending (100–200)')
    expect(clip).toHaveTextContent('5-4-1')
    expect(clip.title).not.toContain('5-4-1')
  })

  describe('playhead snapping', () => {
    function pauseAt(frame = 260) {
      usePlaybackStore.setState({
        currentFrame: frame,
        isVideoLoaded: true,
        isPlaying: false,
        totalFrames: 900,
        filename: 'match.mp4',
        frameIndex: { fps: 30, count: 900, ptsMs: [] },
      })
    }

    function mountSized(
      annotation = baseAnnotation,
      viewportRef?: { current: HTMLDivElement }
    ) {
      const rendered = render(
        <TimelineClip
          annotation={annotation}
          zoomLevel={30}
          viewportRef={viewportRef}
        />
      )
      const clip = rendered.container.querySelector<HTMLElement>(
        '[data-annotation-id]'
      )!
      vi.spyOn(clip, 'getBoundingClientRect').mockReturnValue({
        left: annotation.startFrame,
        right: annotation.endFrame ?? annotation.startFrame + 10,
        width:
          (annotation.endFrame ?? annotation.startFrame + 10) -
          annotation.startFrame,
        top: 30,
        bottom: 50,
        height: 20,
      } as DOMRect)
      return { ...rendered, clip }
    }

    function down(clip: HTMLElement, x = 198) {
      fireEvent.pointerDown(clip, { button: 0, clientX: x, pointerId: 1 })
    }
    function move(clip: HTMLElement, x = 254, altKey = false) {
      fireEvent.pointerMove(clip, { clientX: x, pointerId: 1, altKey })
    }
    // A committing release settles its save a microtask later; flush that
    // inside `act` so the preview being cleared is part of the test.
    async function up(clip: HTMLElement, x = 254, altKey = false) {
      fireEvent.pointerUp(clip, { clientX: x, pointerId: 1, altKey })
      await act(async () => {})
    }

    it.each([
      ['extend right', 260, 198, 254, 100, 260],
      ['shorten right', 160, 198, 164, 100, 160],
      ['extend left', 60, 102, 64, 60, 200],
      ['shorten left', 140, 102, 136, 140, 200],
    ] as const)(
      '%s and leave the other endpoint fixed',
      async (_, target, from, to, startFrame, endFrame) => {
        pauseAt(target)
        const { clip } = mountSized()
        down(clip, from)
        move(clip, to)
        expect(clip).toHaveAttribute('title', `(${startFrame}–${endFrame})`)
        expect(clip).toHaveClass('transition-none')
        expect(screen.getByRole('status')).toHaveTextContent(
          `Snapped to frame ${target}`
        )
        expect(clip).not.toContainElement(screen.getByRole('status'))
        expect(updateSpy).not.toHaveBeenCalled()
        await up(clip, to)
        expect(updateSpy).toHaveBeenCalledExactlyOnceWith(
          '/tmp/project',
          expect.objectContaining({ startFrame, endFrame })
        )
        expect(screen.queryByRole('status')).not.toBeInTheDocument()
      }
    )

    it('holds through the release tolerance and requires reentry after detaching', async () => {
      pauseAt()
      const { clip } = mountSized()
      down(clip)
      move(clip)
      move(clip, 268) // raw endpoint 270, 10px from target
      expect(screen.getByRole('status')).toBeInTheDocument()
      move(clip, 273)
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      move(clip, 268)
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      move(clip, 264)
      expect(screen.getByRole('status')).toBeInTheDocument()
    })

    it('updates Alt bypass immediately without moving the pointer', async () => {
      pauseAt()
      const { clip } = mountSized()
      down(clip)
      move(clip)
      fireEvent.keyDown(window, { key: 'Alt', altKey: true })
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      expect(clip).toHaveAttribute('title', '(100–256)')
      fireEvent.keyUp(window, { key: 'Alt' })
      expect(screen.getByRole('status')).toBeInTheDocument()
      await up(clip)
      expect(updateSpy).toHaveBeenCalledWith(
        '/tmp/project',
        expect.objectContaining({ endFrame: 260 })
      )
    })

    it('keeps a bare Alt press from reaching the window menu during a gesture', async () => {
      pauseAt()
      const { clip } = mountSized()
      // `fireEvent` returns false when the event's default was prevented.
      expect(fireEvent.keyDown(window, { key: 'Alt', altKey: true })).toBe(true)
      down(clip)
      move(clip)
      expect(fireEvent.keyDown(window, { key: 'Alt', altKey: true })).toBe(
        false
      )
      expect(fireEvent.keyUp(window, { key: 'Alt' })).toBe(false)
      await up(clip)
      expect(fireEvent.keyDown(window, { key: 'Alt', altKey: true })).toBe(true)
    })

    it('snaps to the last indexed frame when the estimated total falls short', async () => {
      // Variable-rate video: 12 real frames, but duration × average fps says 10.
      const ptsMs = Array.from({ length: 12 }, (_, i) => i * 100)
      usePlaybackStore.setState({
        currentFrame: 11,
        isVideoLoaded: true,
        isPlaying: false,
        totalFrames: 10,
        filename: 'match.mp4',
        frameIndex: { fps: 10, count: 12, ptsMs },
      })
      // 100 px/s over 100 ms frames: one frame is 10 px, so pixels are frames × 10.
      const { container } = render(
        <TimelineClip
          annotation={{ ...baseAnnotation, startFrame: 2, endFrame: 8 }}
          zoomLevel={100}
        />
      )
      const clip = container.querySelector<HTMLElement>('[data-annotation-id]')!
      vi.spyOn(clip, 'getBoundingClientRect').mockReturnValue({
        left: 20,
        right: 80,
        width: 60,
        top: 30,
        bottom: 50,
        height: 20,
      } as DOMRect)
      down(clip, 78)
      move(clip, 104) // raw end at 106 px, 4 px short of frame 11 at 110 px
      expect(screen.getByRole('status')).toHaveTextContent(
        'Snapped to frame 11'
      )
      await up(clip, 104)
      expect(updateSpy).toHaveBeenCalledWith(
        '/tmp/project',
        expect.objectContaining({ startFrame: 2, endFrame: 11 })
      )
    })

    it('holds the released range until the save settles and defers a new gesture', async () => {
      pauseAt()
      let settle: (saved: Annotation | null) => void = () => {}
      updateSpy.mockReturnValue(
        new Promise<Annotation | null>(resolve => {
          settle = resolve
        })
      )
      const { clip } = mountSized()
      down(clip)
      move(clip)
      fireEvent.pointerUp(clip, { clientX: 254, pointerId: 1 })
      // Released, not yet saved: the new range stays, the snap hint goes.
      expect(clip).toHaveAttribute('title', '(100–260)')
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      // A second gesture now would start from the range being replaced.
      down(clip)
      move(clip, 230)
      fireEvent.pointerUp(clip, { clientX: 230, pointerId: 1 })
      expect(clip).toHaveAttribute('title', '(100–260)')
      expect(updateSpy).toHaveBeenCalledTimes(1)

      await act(async () => settle({ ...baseAnnotation, endFrame: 260 }))
      // The prop is unchanged in this harness, so the clip shows it again.
      expect(clip).toHaveAttribute('title', '(100–200)')
      // And the next gesture works.
      down(clip)
      move(clip)
      await up(clip)
      expect(updateSpy).toHaveBeenCalledTimes(2)
    })

    it('uses the release position and modifier rather than a stale preview', async () => {
      pauseAt()
      const { clip } = mountSized()
      down(clip)
      move(clip)
      await up(clip, 262, true)
      expect(updateSpy).toHaveBeenCalledWith(
        '/tmp/project',
        expect.objectContaining({ endFrame: 264 })
      )
    })

    it.each([0, 3])(
      'does not edit for %s pixels of pointer travel',
      async delta => {
        pauseAt(205)
        const { clip } = mountSized()
        down(clip)
        move(clip, 198 + delta)
        expect(screen.queryByRole('status')).not.toBeInTheDocument()
        await up(clip, 198 + delta)
        expect(updateSpy).not.toHaveBeenCalled()
      }
    )

    it('does not save a drag that returns to the original range', async () => {
      pauseAt(200)
      const { clip } = mountSized()
      down(clip)
      move(clip, 230)
      await up(clip, 198)
      expect(updateSpy).not.toHaveBeenCalled()
    })

    it.each(['Escape', 'pointercancel', 'lostpointercapture', 'blur'])(
      'cancels on %s and ignores a later release',
      async reason => {
        pauseAt()
        const { clip } = mountSized()
        down(clip)
        move(clip)
        if (reason === 'Escape') fireEvent.keyDown(window, { key: 'Escape' })
        else if (reason === 'blur') fireEvent.blur(window)
        else if (reason === 'pointercancel') fireEvent.pointerCancel(clip)
        else fireEvent(clip, new Event(reason))
        expect(screen.queryByRole('status')).not.toBeInTheDocument()
        expect(clip).toHaveAttribute('title', '(100–200)')
        await up(clip)
        expect(updateSpy).not.toHaveBeenCalled()
      }
    )

    it('does not snap to a playhead moving during playback', async () => {
      pauseAt()
      usePlaybackStore.setState({ isPlaying: true })
      const { clip } = mountSized()
      down(clip)
      move(clip)
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      await up(clip)
      expect(updateSpy).toHaveBeenCalledWith(
        '/tmp/project',
        expect.objectContaining({ endFrame: 256 })
      )
      expect(usePlaybackStore.getState().isPlaying).toBe(true)
      expect(usePlaybackStore.getState().seekTrigger).toBeNull()
    })

    it.each(['frame', 'playback', 'index'])(
      'clears a snap when %s changes and does not recapture this gesture',
      async change => {
        pauseAt()
        const { clip } = mountSized()
        down(clip)
        move(clip)
        act(() => {
          if (change === 'frame')
            usePlaybackStore.setState({ currentFrame: 265 })
          else if (change === 'playback')
            usePlaybackStore.setState({ isPlaying: true })
          else
            usePlaybackStore.setState({
              frameIndex: { fps: 30, count: 900, ptsMs: [] },
            })
        })
        expect(screen.queryByRole('status')).not.toBeInTheDocument()
        act(() =>
          usePlaybackStore.setState({ currentFrame: 260, isPlaying: false })
        )
        move(clip)
        expect(screen.queryByRole('status')).not.toBeInTheDocument()
        await up(clip)
        expect(updateSpy).toHaveBeenCalledWith(
          '/tmp/project',
          expect.objectContaining({ endFrame: 256 })
        )
      }
    )

    it('accounts for viewport offset and scrolling during the gesture', async () => {
      pauseAt()
      const viewport = document.createElement('div')
      viewport.scrollLeft = 80
      vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({
        left: 350,
      } as DOMRect)
      const { clip } = mountSized(baseAnnotation, { current: viewport })
      down(clip)
      move(clip, 204) // raw end 206 before further scrolling
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      viewport.scrollLeft = 130
      fireEvent.scroll(viewport) // raw end 256, without moving the pointer
      expect(screen.getByRole('status')).toHaveTextContent('260')
      await up(clip, 204)
      expect(updateSpy).toHaveBeenCalledWith(
        '/tmp/project',
        expect.objectContaining({ endFrame: 260 })
      )
    })

    it.each(['zoom', 'range', 'project', 'source', 'retag'])(
      'cancels the draft when %s changes',
      async change => {
        pauseAt()
        const { clip, rerender } = mountSized()
        down(clip)
        move(clip)
        if (change === 'zoom')
          rerender(<TimelineClip annotation={baseAnnotation} zoomLevel={60} />)
        else if (change === 'range')
          rerender(
            <TimelineClip
              annotation={{ ...baseAnnotation, endFrame: 240 }}
              zoomLevel={30}
            />
          )
        else
          act(() => {
            if (change === 'project')
              useProjectStore.setState({ currentProject: null })
            else if (change === 'source')
              usePlaybackStore.setState({ filename: 'other.mp4' })
            else
              useAnnotationRetagStore.setState({
                session: {
                  id: 'retag',
                  projectId: 'p1',
                  projectDir: '/tmp/project',
                  annotationId: 'a1',
                  originalTag: {
                    category: 'Phase A',
                    subcategory: null,
                    label: 'Test',
                  },
                  draftButtonId: null,
                  draftTag: null,
                  originalTeam: null,
                  draftTeam: null,
                  phase: 'choosing',
                },
              })
          })
        expect(screen.queryByRole('status')).not.toBeInTheDocument()
        await up(clip)
        expect(updateSpy).not.toHaveBeenCalled()
      }
    )

    it('cleans up subscriptions and keyboard events when the clip is removed', async () => {
      pauseAt()
      const subscribe = vi.spyOn(usePlaybackStore, 'subscribe')
      const { clip, unmount } = mountSized()
      down(clip)
      move(clip)
      expect(subscribe).toHaveBeenCalled()
      unmount()
      act(() => usePlaybackStore.setState({ currentFrame: 270 }))
      fireEvent.keyDown(window, { key: 'Alt' })
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(updateSpy).not.toHaveBeenCalled()
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    })

    it('keeps the right handle reachable on a narrow tag', async () => {
      pauseAt(160)
      const { clip } = mountSized({ ...baseAnnotation, endFrame: 108 })
      down(clip, 107)
      move(clip, 156)
      await up(clip, 156)
      expect(updateSpy).toHaveBeenCalledWith(
        '/tmp/project',
        expect.objectContaining({ startFrame: 100, endFrame: 160 })
      )
    })

    it.each([
      ['start', 296, 260, 360],
      ['end', 196, 160, 260],
    ] as const)(
      'moves the body until its %s edge lands on the playhead',
      async (_, to, startFrame, endFrame) => {
        pauseAt(260)
        const { clip } = mountSized()
        down(clip, 140)
        move(clip, to)
        expect(clip).toHaveAttribute('title', `(${startFrame}–${endFrame})`)
        expect(screen.getByRole('status')).toHaveTextContent(
          'Snapped to frame 260'
        )
        await up(clip, to)
        expect(updateSpy).toHaveBeenCalledExactlyOnceWith(
          '/tmp/project',
          expect.objectContaining({ startFrame, endFrame })
        )
        expect(screen.queryByRole('status')).not.toBeInTheDocument()
      }
    )

    it('moves a point annotation onto the playhead', async () => {
      pauseAt(160)
      const { clip } = mountSized({ ...baseAnnotation, endFrame: null })
      down(clip, 105)
      move(clip, 161)
      expect(clip).toHaveAttribute('title', '(160)')
      expect(screen.getByRole('status')).toHaveTextContent(
        'Snapped to frame 160'
      )
      await up(clip, 161)
      expect(updateSpy).toHaveBeenCalledWith(
        '/tmp/project',
        expect.objectContaining({ startFrame: 160, endFrame: null })
      )
    })

    it('moves without snapping under Alt or during playback', async () => {
      pauseAt(260)
      const { clip, unmount } = mountSized()
      down(clip, 140)
      move(clip, 296, true)
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      await up(clip, 296, true)
      expect(updateSpy).toHaveBeenLastCalledWith(
        '/tmp/project',
        expect.objectContaining({ startFrame: 256, endFrame: 356 })
      )
      unmount()
      usePlaybackStore.setState({ isPlaying: true })
      const playing = mountSized().clip
      down(playing, 140)
      move(playing, 296)
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      await up(playing, 296)
      expect(updateSpy).toHaveBeenLastCalledWith(
        '/tmp/project',
        expect.objectContaining({ startFrame: 256, endFrame: 356 })
      )
    })

    it('persists once and restores exact ranges through the real undo store', async () => {
      pauseAt()
      useAnnotationStore.setState({ updateAnnotation: realUpdateAnnotation })
      vi.mocked(commands.updateAnnotation).mockResolvedValue({
        status: 'ok',
        data: { ...baseAnnotation, endFrame: 260 },
      })
      vi.mocked(commands.restoreAnnotation).mockResolvedValue({
        status: 'ok',
        data: baseAnnotation,
      })
      vi.mocked(commands.updateAnnotation).mockClear()
      const { clip } = mountSized()
      down(clip)
      move(clip, 250)
      move(clip)
      await up(clip)
      await waitFor(() => expect(useUndoStore.getState().past).toHaveLength(1))
      expect(commands.updateAnnotation).toHaveBeenCalledTimes(1)
      expect(useAnnotationStore.getState().annotations[0]?.endFrame).toBe(260)
      act(() => usePlaybackStore.setState({ currentFrame: 400 }))
      await act(() => useUndoStore.getState().undo())
      expect(useAnnotationStore.getState().annotations[0]).toEqual(
        baseAnnotation
      )
      await act(() => useUndoStore.getState().redo())
      expect(useAnnotationStore.getState().annotations[0]).toEqual({
        ...baseAnnotation,
        endFrame: 260,
      })
      expect(useUndoStore.getState().past).toHaveLength(1)
    })

    it('leaves saved data and undo unchanged if persistence fails', async () => {
      pauseAt()
      useAnnotationStore.setState({ updateAnnotation: realUpdateAnnotation })
      vi.mocked(commands.updateAnnotation).mockResolvedValue({
        status: 'error',
        error: { type: 'Database', message: 'Write failed' },
      })
      const errorToast = vi.spyOn(toast, 'error')
      const { clip } = mountSized()
      down(clip)
      move(clip)
      await up(clip)
      await waitFor(() =>
        expect(errorToast).toHaveBeenCalledWith(
          'Could not save the annotation range. Please try again.'
        )
      )
      expect(clip).toHaveAttribute('title', '(100–200)')
      expect(useAnnotationStore.getState().annotations).toEqual([
        baseAnnotation,
      ])
      expect(useUndoStore.getState().past).toHaveLength(0)
    })
  })
})
