import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { TimelineTrack } from './TimelineTrack'
import type { TrackGroup } from '../hooks/useGroupedTracks'
import type { Annotation } from '@/lib/bindings'

interface TimelineTracksProps {
  zoomLevel: number
  duration: number
  groups: TrackGroup[]
  onClipDoubleClick?: (annotation: Annotation) => void
}

export function TimelineTracks({
  zoomLevel,
  groups,
  onClipDoubleClick,
}: TimelineTracksProps) {
  const fps = usePlaybackStore(state => state.fps)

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
        <div key={group.category} className="relative">
          <TimelineTrack
            label={group.category}
            annotations={group.items}
            zoomLevel={zoomLevel}
            fps={fps}
            onClipDoubleClick={onClipDoubleClick}
          />
        </div>
      ))}
    </div>
  )
}
