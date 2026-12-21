import { qualifierSummary } from '@/features/annotation/utils/qualifiers'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { tagName, tagColor } from '@/features/annotation/utils/annotationTag'
import { toast } from 'sonner'
import i18n from '@/i18n/config'
import { useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useClipDrag, type ClipDragMode } from '../hooks/useClipDrag'
import type { Annotation } from '@/lib/bindings'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { cn } from '@/lib/utils'
import { getContrastColor } from '@/lib/color-contrast'
import { Video } from 'lucide-react'
import type { TimelineGroupingMode } from '../utils/groupAnnotations'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'
import { usePlaybackStore } from '@/shared/stores/playbackStore'

interface TimelineClipProps {
  annotation: Annotation
  zoomLevel: number
  viewportRef?: RefObject<HTMLDivElement | null>
  groupingMode?: TimelineGroupingMode
  /** A color in place of the tag's: the clip's team while both show. */
  color?: string | null
  /** What the tooltip names first: the clip's team. */
  context?: string | null
  onDoubleClick?: (annotation: Annotation) => void
}

const EDGE_HANDLE_PX = 6
const SNAPPED_EDGE = 'bg-white shadow-[0_0_4px_white]'

export function TimelineClip({
  annotation,
  zoomLevel,
  viewportRef,
  groupingMode = 'category',
  color: colorOverride,
  context,
  onDoubleClick,
}: TimelineClipProps) {
  const { t } = useTranslation()
  const selectedId = useAnnotationStore(state => state.selectedAnnotationId)
  const selectAnnotation = useAnnotationStore(state => state.selectAnnotation)
  const currentProject = useProjectStore(state => state.currentProject)

  const session = useAnnotationRetagStore(state => state.session)
  const lastSaved = useAnnotationRetagStore(state => state.lastSaved)
  const draftTag =
    session?.annotationId === annotation.id ? session.draftTag : null
  const shownTag = draftTag ?? annotation
  const isSelected = selectedId === annotation.id
  const frameIndex = usePlaybackStore(state => state.frameIndex)
  const hasRange = annotation.endFrame !== null

  const { drag, startDrag, moveDrag, finishDrag, cancelDrag } = useClipDrag({
    annotation,
    zoomLevel,
    viewportRef,
    projectDir: currentProject?.projectDir,
    blocked: !!session,
  })
  const [hoverMode, setHoverMode] = useState<ClipDragMode | null>(null)

  const buttons = useCodeWindowStore(state => state.layout?.buttons)
  const color = colorOverride ?? tagColor(shownTag, buttons)

  // Display frames track the drag preview while dragging, otherwise the
  // committed annotation. This lets the clip visually follow the pointer
  // before we hit the DB.
  const displayStart = drag ? drag.startFrame : annotation.startFrame
  const displayEnd = drag ? drag.endFrame : annotation.endFrame

  const left = presentationTimeOfFrame(frameIndex, displayStart) * zoomLevel
  const width =
    displayEnd != null
      ? (presentationTimeOfFrame(frameIndex, displayEnd) -
          presentationTimeOfFrame(frameIndex, displayStart)) *
        zoomLevel
      : 10 // Default width for point events

  const zoneFromOffset = (
    offsetX: number,
    elementWidth: number
  ): ClipDragMode => {
    if (!hasRange) return 'move'
    if (elementWidth <= EDGE_HANDLE_PX * 2) {
      return offsetX <= elementWidth / 2 ? 'resize-left' : 'resize-right'
    }
    if (offsetX <= EDGE_HANDLE_PX) return 'resize-left'
    if (offsetX >= elementWidth - EDGE_HANDLE_PX) return 'resize-right'
    return 'move'
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return // left button only
    e.stopPropagation()

    if (useAnnotationRetagStore.getState().session) {
      if (
        useAnnotationRetagStore.getState().session?.annotationId !==
        annotation.id
      )
        toast.info(i18n.t('timeline.retag.finishFirst'))
      return
    }
    selectAnnotation(annotation.id)

    const target = e.currentTarget
    const rect = target.getBoundingClientRect()
    const offsetX = e.clientX - rect.left
    const mode = zoneFromOffset(offsetX, rect.width)

    startDrag(e, mode)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (drag) {
      moveDrag(e)
    } else {
      const rect = e.currentTarget.getBoundingClientRect()
      const next = zoneFromOffset(e.clientX - rect.left, rect.width)
      if (next !== hoverMode) setHoverMode(next)
    }
  }

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (!useAnnotationRetagStore.getState().session) onDoubleClick?.(annotation)
  }

  // Cursor reflects current intent: which edge or the body will be acted
  // on. While dragging, lock to the gesture's mode regardless of where
  // the pointer wanders.
  const activeMode = drag?.mode ?? hoverMode ?? 'move'
  const cursor = session
    ? 'pointer'
    : drag
      ? activeMode === 'move'
        ? 'grabbing'
        : 'ew-resize'
      : activeMode === 'move'
        ? 'grab'
        : 'ew-resize'
  // The team first, when the row holds both teams' clips, then the level of
  // the tag the row does not name.
  const tooltipContext = [
    context,
    groupingMode === 'category'
      ? annotation.subcategory?.trim()
      : annotation.category.trim(),
  ]
    .filter(Boolean)
    .join(' · ')
  const frameRange = `${displayStart}${displayEnd != null ? `–${displayEnd}` : ''}`
  const qualifiers = qualifierSummary(annotation.qualifiers)
  const tooltip = `${tooltipContext ? `${tooltipContext} ` : ''}(${frameRange})${
    annotation.clipPath ? ' [Clip]' : ''
  }${qualifiers ? `\n${qualifiers}` : ''}`

  return (
    <>
      <div
        // Remount the clip DOM after each save so the short pulse also repeats
        // when consecutive replacements remain in the same timeline row.
        key={
          lastSaved?.annotationId === annotation.id
            ? lastSaved.token
            : annotation.id
        }
        data-annotation-id={annotation.id}
        data-retag-draft={!!draftTag || undefined}
        className={cn(
          'group absolute h-5 top-1 rounded text-[9px] px-1 overflow-hidden whitespace-nowrap leading-5 select-none transition-all',
          'hover:brightness-110 hover:shadow-sm',
          isSelected
            ? 'ring-2 ring-white z-10 shadow-md brightness-110'
            : 'opacity-80',
          drag && 'z-20 shadow-lg brightness-110 transition-none',
          draftTag && 'outline outline-2 outline-cyan-300',
          lastSaved?.annotationId === annotation.id &&
            'motion-safe:animate-[pulse_700ms_ease-in-out_2]'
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
        onPointerUp={finishDrag}
        onPointerCancel={cancelDrag}
        onPointerLeave={() => {
          if (!drag) setHoverMode(null)
        }}
        onDoubleClick={handleDoubleClick}
      >
        <div className="flex items-center gap-1 overflow-hidden h-full">
          {annotation.clipPath && <Video className="h-3 w-3 shrink-0" />}
          {width > 20 && <span className="truncate">{tagName(shownTag)}</span>}
        </div>

        {/* Resize-handle affordances. Only visible on hover/selection and
          only meaningful for range annotations — point events have no
          endFrame to resize. */}
        {hasRange && !session && (
          <>
            <div
              className={cn(
                'absolute left-0 top-0 bottom-0 w-1 bg-white/40 pointer-events-none transition-opacity',
                drag?.snapEdge === 'start' && SNAPPED_EDGE,
                isSelected || hoverMode || drag
                  ? 'opacity-100'
                  : 'opacity-0 group-hover:opacity-100'
              )}
            />
            <div
              className={cn(
                'absolute right-0 top-0 bottom-0 w-1 bg-white/40 pointer-events-none transition-opacity',
                drag?.snapEdge === 'end' && SNAPPED_EDGE,
                isSelected || hoverMode || drag
                  ? 'opacity-100'
                  : 'opacity-0 group-hover:opacity-100'
              )}
            />
          </>
        )}
        {/* A point annotation sits at its left edge, so that is what snapped. */}
        {!hasRange && drag?.snapEdge && (
          <div
            className={cn(
              'absolute left-0 top-0 bottom-0 w-1 pointer-events-none',
              SNAPPED_EDGE
            )}
          />
        )}
      </div>
      {drag?.snapEdge &&
        createPortal(
          <div
            role="status"
            className="fixed z-[100] pointer-events-none rounded border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md"
            style={{
              left: Math.max(8, Math.min(drag.hintX, window.innerWidth - 320)),
              top: Math.min(drag.hintY, window.innerHeight - 64),
              maxWidth: 'min(320px, calc(100vw - 16px))',
            }}
          >
            <div>
              {t('timeline.resize.snapped', {
                frame:
                  drag.snapEdge === 'start' ? drag.startFrame : drag.endFrame,
              })}
            </div>
            <div className="text-muted-foreground">
              {t('timeline.resize.bypass')}
            </div>
          </div>,
          document.body
        )}
    </>
  )
}
