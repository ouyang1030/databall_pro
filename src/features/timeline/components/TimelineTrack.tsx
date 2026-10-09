import type { RefObject } from 'react'
import type { Annotation } from '@/lib/bindings'
import { TimelineClip } from './TimelineClip'
import type { TimelineGroupingMode } from '../utils/groupAnnotations'

interface TimelineTrackProps {
  label: string
  annotations: Annotation[]
  zoomLevel: number
  viewportRef?: RefObject<HTMLDivElement | null>
  groupingMode: TimelineGroupingMode
  onClipDoubleClick?: (annotation: Annotation) => void
}

export function TimelineTrack({
  annotations,
  zoomLevel,
  viewportRef,
  groupingMode,
  onClipDoubleClick,
}: TimelineTrackProps) {
  return (
    <div className="flex h-8 border-b border-border/50 bg-panel/30 relative group">
      {/* Track Header (Sticky left could be complex in scroll, keeping simple for now) 
          Actually, Sticky Header is needed. 
          But for now let's just render track content. 
          The labels usually go in a separate sidebar. 
          Wait, Plan said "TimelineTracks" iterates. 
          Let's assume this component just renders the clips strip. 
          The label might be handled by a parent layout (Sidebar + Track Area).
          However, keeping it self-contained for MVP.
      */}

      {/* Visual background guide */}
      <div className="absolute inset-0 w-full h-full" />

      {annotations.map(a => (
        <TimelineClip
          key={a.id}
          annotation={a}
          zoomLevel={zoomLevel}
          viewportRef={viewportRef}
          groupingMode={groupingMode}
          onDoubleClick={onClipDoubleClick}
        />
      ))}
    </div>
  )
}
