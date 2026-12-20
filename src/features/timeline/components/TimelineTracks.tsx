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
  onClipDoubleClick?: (annotation: Annotation) => void
}

export function TimelineTracks({
  zoomLevel,
  viewportRef,
  groups,
  groupingMode,
  clipColor,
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
        <div key={group.key} className="relative">
          {/* Keeps the row level with its heading in TrackLabels. */}
          {group.heading && (
            <div className="h-6 border-b border-border/50 bg-panel/50" />
          )}
          <TimelineTrack
            label={group.label}
            annotations={group.items}
            zoomLevel={zoomLevel}
            viewportRef={viewportRef}
            groupingMode={groupingMode}
            clipColor={clipColor}
            onClipDoubleClick={onClipDoubleClick}
          />
        </div>
      ))}
    </div>
  )
}
