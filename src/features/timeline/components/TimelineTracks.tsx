import type { RefObject } from 'react'
import { TimelineTrack } from './TimelineTrack'
import type {
  TimelineGroupingMode,
  TrackGroup,
} from '../utils/groupAnnotations'
import type { Annotation } from '@/lib/bindings'

interface TimelineTracksProps {
  zoomLevel: number
  viewportRef?: RefObject<HTMLDivElement | null>
  duration: number
  groups: TrackGroup[]
  groupingMode: TimelineGroupingMode
  /** A clip's color in place of its tag's, or null to keep the tag's. */
  clipColor?: (annotation: Annotation) => string | null
  /** The tooltip's context of a clip, in place of the other level. */
  clipContext?: (annotation: Annotation) => string | null
  onClipDoubleClick?: (annotation: Annotation) => void
}

export function TimelineTracks({
  zoomLevel,
  viewportRef,
  groups,
  groupingMode,
  clipColor,
  clipContext,
  onClipDoubleClick,
}: TimelineTracksProps) {
  if (groups.length === 0) {
    return (
      <div className="h-24 flex items-center justify-center text-foreground-subtle text-xs italic">
        {/* Empty state handled by parent or labels */}
      </div>
    )
  }

  return (
    <div className="w-full relative min-h-[100px]">
      {groups.map(group => (
        <div key={group.key} className="relative" data-track-key={group.key}>
          <TimelineTrack
            label={group.label}
            annotations={group.items}
            zoomLevel={zoomLevel}
            viewportRef={viewportRef}
            groupingMode={groupingMode}
            clipColor={clipColor}
            clipContext={clipContext}
            onClipDoubleClick={onClipDoubleClick}
          />
        </div>
      ))}
    </div>
  )
}
