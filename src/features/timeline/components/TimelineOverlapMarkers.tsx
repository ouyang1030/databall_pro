import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Annotation, FrameIndex } from '@/lib/bindings'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { tagPath } from '@/features/annotation/utils/annotationTag'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import {
  groupOverlapMarkers,
  overlapParticipants,
  type OverlapRange,
  type OverlapMarkerGroup,
} from '../utils/detectAnnotationOverlaps'
import type { TimelineGroupingMode } from '../utils/groupAnnotations'

interface TimelineOverlapMarkersProps {
  ranges: OverlapRange[]
  annotations: Annotation[]
  /** The name of the row an annotation shows in. */
  rowOf?: (annotation: Annotation) => string | undefined
  zoomLevel: number
  groupingMode: TimelineGroupingMode
  onSelect: (annotation: Annotation) => void
}

export function TimelineOverlapMarkers(props: TimelineOverlapMarkersProps) {
  const frameIndex = usePlaybackStore(state => state.frameIndex)
  const groups = groupOverlapMarkers(props.ranges, frameIndex, props.zoomLevel)
  return groups.map(group => (
    <OverlapMarkerButton
      key={group.markers.map(m => `${m.startFrame}:${m.endFrame}`).join(',')}
      group={group}
      frameIndex={frameIndex}
      annotations={props.annotations}
      groupingMode={props.groupingMode}
      rowOf={props.rowOf}
      onSelect={props.onSelect}
    />
  ))
}

/** Ruler-style clock (m:ss) with millisecond precision. */
function formatClock(seconds: number): string {
  const ms = Math.round(seconds * 1000)
  const m = Math.floor(ms / 60000)
  const s = ((ms % 60000) / 1000).toFixed(3).padStart(6, '0')
  return `${m}:${s}`
}

function OverlapMarkerButton({
  group,
  frameIndex,
  annotations,
  groupingMode,
  rowOf,
  onSelect,
}: {
  group: OverlapMarkerGroup
  frameIndex: FrameIndex | null
  annotations: Annotation[]
  groupingMode: TimelineGroupingMode
  rowOf?: (annotation: Annotation) => string | undefined
  onSelect: (annotation: Annotation) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [hovered, setHovered] = useState(false)
  const lockedId = useAnnotationRetagStore(state => state.session?.annotationId)
  const seekToFrame = usePlaybackStore(state => state.seekToFrame)
  const describe = (range: OverlapRange) => {
    const start = presentationTimeOfFrame(frameIndex, range.startFrame)
    const end = presentationTimeOfFrame(frameIndex, range.endFrame)
    return t('timeline.overlap.range', {
      start: formatClock(start),
      end: formatClock(end),
      duration: (end - start).toFixed(3),
      startFrame: range.startFrame,
      endFrame: range.endFrame,
    })
  }
  const details =
    open || hovered
      ? group.markers.map(range => ({
          range,
          participants: overlapParticipants(annotations, range),
        }))
      : []
  const label = group.markers.map(describe).join('; ')
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip onOpenChange={setHovered}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={label}
              className="absolute top-0 h-3 z-10 cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
              style={{ left: group.left, width: group.right - group.left }}
              onMouseDown={e => e.stopPropagation()}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
              }}
              onClick={() => {
                const firstMarker = group.markers[0]
                if (!open && group.markers.length === 1 && firstMarker)
                  seekToFrame(firstMarker.startFrame)
              }}
            >
              {group.markers.map(marker => (
                <span
                  key={`${marker.source}:${marker.startFrame}`}
                  data-overlap-start={marker.startFrame}
                  data-overlap-end={marker.endFrame}
                  className="absolute top-0 h-1 rounded-sm bg-timeline-overlap pointer-events-none"
                  style={{
                    left: marker.left - group.left,
                    width: marker.width,
                  }}
                />
              ))}
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        {!open && (
          <TooltipContent
            className="max-w-80 max-h-48 overflow-auto"
            onMouseDown={e => e.stopPropagation()}
          >
            {details.map(({ range, participants }) => (
              <div key={`${range.source}:${range.startFrame}`}>
                <div>{describe(range)}</div>
                <div>{participants.map(tagPath).join(' · ')}</div>
              </div>
            ))}
          </TooltipContent>
        )}
      </Tooltip>
      <PopoverContent
        aria-label={t('timeline.overlap.details')}
        className="w-80 max-h-72 overflow-y-auto p-2"
        onMouseDown={e => e.stopPropagation()}
        onKeyDown={e => e.stopPropagation()}
      >
        <div className="text-xs font-medium px-2">
          {t('timeline.overlap.details')}
        </div>
        {lockedId && (
          <p className="text-xs text-muted-foreground px-2">
            {t('timeline.retag.finishFirst')}
          </p>
        )}
        {details.map(({ range, participants }) => (
          <div key={`${range.source}:${range.startFrame}`}>
            <Button
              variant="ghost"
              className="h-auto w-full whitespace-normal text-start justify-start text-xs"
              onClick={() => seekToFrame(range.startFrame)}
            >
              {describe(range)}
            </Button>
            {participants.map(annotation => (
              <Button
                key={annotation.id}
                variant="ghost"
                className="h-auto w-full flex-col items-start whitespace-normal text-start text-xs"
                disabled={!!lockedId && lockedId !== annotation.id}
                onClick={() => {
                  onSelect(annotation)
                  setOpen(false)
                }}
              >
                <span>{tagPath(annotation)}</span>
                <span className="text-muted-foreground">
                  {t('timeline.overlap.row', {
                    row:
                      rowOf?.(annotation) ??
                      ((groupingMode === 'subcategory' &&
                        annotation.subcategory?.trim()) ||
                        annotation.category.trim() ||
                        t('timeline.uncategorized')),
                  })}
                </span>
              </Button>
            ))}
          </div>
        ))}
      </PopoverContent>
    </Popover>
  )
}
