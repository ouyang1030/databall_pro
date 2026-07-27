import { useState } from 'react'
import type { Annotation } from '@/lib/bindings'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { cn } from '@/lib/utils'
import { getContrastColor } from '@/lib/color-contrast'
import { Video } from 'lucide-react'
import type { TimelineGroupingMode } from '../hooks/useGroupedTracks'

interface TimelineClipProps {
  annotation: Annotation
  zoomLevel: number
  fps: number
  groupingMode?: TimelineGroupingMode
  onDoubleClick?: (annotation: Annotation) => void
}

type DragMode = 'move' | 'resize-left' | 'resize-right'

interface DragState {
  mode: DragMode
  startX: number
  origStartFrame: number
  origEndFrame: number | null
  previewStart: number
  previewEnd: number | null
  moved: boolean
}

// Pixels from each edge that count as a resize handle (only when the clip
// has an endFrame). Generous enough to grab comfortably without crowding
// the move zone on narrow clips.
const EDGE_HANDLE_PX = 6
// Below this pointer travel we treat the gesture as a click, not a drag —
// so a sloppy click still selects the clip but doesn't write to the DB.
const DRAG_THRESHOLD_PX = 3

export function TimelineClip({
  annotation,
  zoomLevel,
  fps,
  groupingMode = 'category',
  onDoubleClick,
}: TimelineClipProps) {
  const selectedId = useAnnotationStore(state => state.selectedAnnotationId)
  const selectAnnotation = useAnnotationStore(state => state.selectAnnotation)
  const updateAnnotation = useAnnotationStore(state => state.updateAnnotation)
  const currentProject = useProjectStore(state => state.currentProject)

  const isSelected = selectedId === annotation.id
  const actualFps = fps || 25 // Fallback to 25 fps
  const hasRange = annotation.endFrame !== null

  const [drag, setDrag] = useState<DragState | null>(null)
  const [hoverMode, setHoverMode] = useState<DragMode | null>(null)

  // Look up the real button color from codeWindowStore by matching label, subcategory, or category.
  // Falls back to a stable hash-based color if no matching button is found.
  const buttons = useCodeWindowStore(state => state.layout?.buttons)
  const color = (() => {
    // 1. Try category + label match if label is present (exact match)
    if (annotation.label) {
      const match = buttons?.find(
        b =>
          b.category.toLowerCase() === annotation.category.toLowerCase() &&
          b.label.toLowerCase() === annotation.label.toLowerCase()
      )
      if (match) return match.color

      // Fallback: match label across categories if category didn't match
      const labelOnlyMatch = buttons?.find(
        b => b.label.toLowerCase() === annotation.label.toLowerCase()
      )
      if (labelOnlyMatch) return labelOnlyMatch.color
    }

    // 2. Try matching category + subcategory
    if (annotation.subcategory) {
      const match = buttons?.find(
        b =>
          b.category.toLowerCase() === annotation.category.toLowerCase() &&
          b.subcategory?.toLowerCase() === annotation.subcategory?.toLowerCase()
      )
      if (match) return match.color

      // Try matching category + label of button against subcategory of annotation
      const catSubLabelMatch = buttons?.find(
        b =>
          b.category.toLowerCase() === annotation.category.toLowerCase() &&
          b.label.toLowerCase() === annotation.subcategory?.toLowerCase()
      )
      if (catSubLabelMatch) return catSubLabelMatch.color

      // Fallback: Try matching label of button against subcategory of annotation
      const subLabelMatch = buttons?.find(
        b => b.label.toLowerCase() === annotation.subcategory?.toLowerCase()
      )
      if (subLabelMatch) return subLabelMatch.color
    }

    // 3. Try matching category
    const categoryMatch = buttons?.find(
      b => b.category.toLowerCase() === annotation.category.toLowerCase()
    )
    if (categoryMatch) return categoryMatch.color

    // 4. Stable hash-based fallback using category/subcategory/label for a better spread
    const hashInput =
      annotation.label ||
      annotation.subcategory ||
      annotation.category ||
      'default'
    let hash = 0
    for (let i = 0; i < hashInput.length; i++) {
      hash = hashInput.charCodeAt(i) + ((hash << 5) - hash)
    }
    const c = (hash & 0x00ffffff).toString(16).toUpperCase()
    return '#' + '00000'.substring(0, 6 - c.length) + c
  })()

  // Display frames track the drag preview while dragging, otherwise the
  // committed annotation. This lets the clip visually follow the pointer
  // before we hit the DB.
  const displayStart = drag ? drag.previewStart : annotation.startFrame
  const displayEnd = drag ? drag.previewEnd : annotation.endFrame

  const left = (displayStart / actualFps) * zoomLevel
  const width =
    displayEnd != null
      ? ((displayEnd - displayStart) / actualFps) * zoomLevel
      : 10 // Default width for point events

  const zoneFromOffset = (offsetX: number, elementWidth: number): DragMode => {
    if (!hasRange) return 'move'
    if (offsetX <= EDGE_HANDLE_PX) return 'resize-left'
    if (offsetX >= elementWidth - EDGE_HANDLE_PX) return 'resize-right'
    return 'move'
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return // left button only
    e.stopPropagation()

    selectAnnotation(annotation.id)

    const target = e.currentTarget
    const rect = target.getBoundingClientRect()
    const offsetX = e.clientX - rect.left
    const mode = zoneFromOffset(offsetX, rect.width)

    target.setPointerCapture(e.pointerId)

    setDrag({
      mode,
      startX: e.clientX,
      origStartFrame: annotation.startFrame,
      origEndFrame: annotation.endFrame,
      previewStart: annotation.startFrame,
      previewEnd: annotation.endFrame,
      moved: false,
    })
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag) {
      // Hover affordance — update cursor zone so the user can see which
      // edge will get grabbed before pressing.
      const rect = e.currentTarget.getBoundingClientRect()
      const offsetX = e.clientX - rect.left
      const next = zoneFromOffset(offsetX, rect.width)
      if (next !== hoverMode) setHoverMode(next)
      return
    }

    const pixelDelta = e.clientX - drag.startX
    const frameDelta = Math.round((pixelDelta / zoomLevel) * actualFps)

    let nextStart = drag.origStartFrame
    let nextEnd = drag.origEndFrame

    if (drag.mode === 'move') {
      nextStart = drag.origStartFrame + frameDelta
      if (drag.origEndFrame !== null) {
        nextEnd = drag.origEndFrame + frameDelta
      }
      // Clamp the whole window so startFrame doesn't go negative; shift
      // both ends together to preserve duration.
      if (nextStart < 0) {
        const correction = -nextStart
        nextStart = 0
        if (nextEnd !== null) nextEnd += correction
      }
    } else if (drag.mode === 'resize-left') {
      nextStart = Math.max(0, drag.origStartFrame + frameDelta)
      if (drag.origEndFrame !== null && nextStart >= drag.origEndFrame) {
        nextStart = drag.origEndFrame - 1
      }
    } else if (drag.mode === 'resize-right') {
      if (drag.origEndFrame !== null) {
        nextEnd = drag.origEndFrame + frameDelta
        if (nextEnd <= drag.origStartFrame) {
          nextEnd = drag.origStartFrame + 1
        }
      }
    }

    const moved = drag.moved || Math.abs(pixelDelta) > DRAG_THRESHOLD_PX

    setDrag({ ...drag, previewStart: nextStart, previewEnd: nextEnd, moved })
  }

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag) return
    e.currentTarget.releasePointerCapture(e.pointerId)

    const changed =
      drag.previewStart !== drag.origStartFrame ||
      drag.previewEnd !== drag.origEndFrame

    if (drag.moved && changed && currentProject) {
      // Persist via the existing store action — picks up undo/redo
      // and broadcasts the update to other windows.
      updateAnnotation(currentProject.projectDir, {
        id: annotation.id,
        projectId: annotation.projectId,
        startFrame: drag.previewStart,
        endFrame: drag.previewEnd,
        label: null,
        notes: null,
      })
    }

    setDrag(null)
  }

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag) return
    e.currentTarget.releasePointerCapture(e.pointerId)
    setDrag(null)
  }

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    onDoubleClick?.(annotation)
  }

  // Cursor reflects current intent: which edge or the body will be acted
  // on. While dragging, lock to the gesture's mode regardless of where
  // the pointer wanders.
  const activeMode = drag?.mode ?? hoverMode ?? 'move'
  const cursor = drag
    ? activeMode === 'move'
      ? 'grabbing'
      : 'ew-resize'
    : activeMode === 'move'
      ? 'grab'
      : 'ew-resize'
  const tooltipContext =
    groupingMode === 'category'
      ? annotation.subcategory?.trim()
      : annotation.category.trim()
  const frameRange = `${displayStart}${displayEnd != null ? `–${displayEnd}` : ''}`
  const tooltip = `${tooltipContext ? `${tooltipContext} ` : ''}(${frameRange})${
    annotation.clipPath ? ' [Clip]' : ''
  }`

  return (
    <div
      className={cn(
        'group absolute h-5 top-1 rounded text-[9px] px-1 overflow-hidden whitespace-nowrap leading-5 select-none transition-all',
        'hover:brightness-110 hover:shadow-sm',
        isSelected
          ? 'ring-2 ring-white z-10 shadow-md brightness-110'
          : 'opacity-80',
        drag && 'z-20 shadow-lg brightness-110'
      )}
      style={{
        left: `${left}px`,
        width: `${Math.max(width, 2)}px`,
        backgroundColor: color,
        color: getContrastColor(color),
        cursor,
        touchAction: 'none',
      }}
      title={tooltip}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onPointerLeave={() => {
        if (!drag) setHoverMode(null)
      }}
      onDoubleClick={handleDoubleClick}
    >
      <div className="flex items-center gap-1 overflow-hidden h-full">
        {annotation.clipPath && <Video className="h-3 w-3 shrink-0" />}
        {width > 20 && <span className="truncate">{annotation.label}</span>}
      </div>

      {/* Resize-handle affordances. Only visible on hover/selection and
          only meaningful for range annotations — point events have no
          endFrame to resize. */}
      {hasRange && (
        <>
          <div
            className={cn(
              'absolute left-0 top-0 bottom-0 w-1 bg-white/40 pointer-events-none transition-opacity',
              isSelected || hoverMode || drag
                ? 'opacity-100'
                : 'opacity-0 group-hover:opacity-100'
            )}
          />
          <div
            className={cn(
              'absolute right-0 top-0 bottom-0 w-1 bg-white/40 pointer-events-none transition-opacity',
              isSelected || hoverMode || drag
                ? 'opacity-100'
                : 'opacity-0 group-hover:opacity-100'
            )}
          />
        </>
      )}
    </div>
  )
}
