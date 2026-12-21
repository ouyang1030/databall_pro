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
  clipColor?: (annotation: Annotation) => string | null
  clipContext?: (annotation: Annotation) => string | null
  onClipDoubleClick?: (annotation: Annotation) => void
}

export function TimelineTrack({
  annotations,
  zoomLevel,
  viewportRef,
  groupingMode,
  clipColor,
  clipContext,
  onClipDoubleClick,
}: TimelineTrackProps) {
  return (
    <div className="flex h-8 border-b border-border/50 bg-panel/30 relative group">
      {/* Visual background guide */}
      <div className="absolute inset-0 w-full h-full" />

      {annotations.map(a => (
        <TimelineClip
          key={a.id}
          annotation={a}
          zoomLevel={zoomLevel}
          viewportRef={viewportRef}
          groupingMode={groupingMode}
          color={clipColor?.(a)}
          context={clipContext?.(a)}
          onDoubleClick={onClipDoubleClick}
        />
      ))}
    </div>
  )
}
