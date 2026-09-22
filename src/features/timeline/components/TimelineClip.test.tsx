import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { TimelineClip } from './TimelineClip'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import type { Annotation } from '@/lib/bindings'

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
  tags: [],
  clipPath: null,
  createdAt: '',
  updatedAt: '',
} as Annotation

describe('TimelineClip drag interactions', () => {
  let updateSpy: ReturnType<typeof vi.fn>
  let selectSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    updateSpy = vi.fn().mockResolvedValue(undefined)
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

  it('commits a shifted startFrame/endFrame when the body is dragged', () => {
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
    act(() => {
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

  it('resizes only the end frame when the right edge is dragged', () => {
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
    act(() => {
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

  it('clamps the move so startFrame never goes negative', () => {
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
    act(() => {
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
})
