import type { Annotation } from '@/lib/bindings'
import { useMemo } from 'react'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { cn } from '@/lib/utils'
import { Video } from 'lucide-react'

interface TimelineClipProps {
  annotation: Annotation
  zoomLevel: number
  fps: number
  onDoubleClick?: (annotation: Annotation) => void
}

export function TimelineClip({
  annotation,
  zoomLevel,
  fps,
  onDoubleClick,
}: TimelineClipProps) {
  const selectedId = useAnnotationStore(state => state.selectedAnnotationId)
  const selectAnnotation = useAnnotationStore(state => state.selectAnnotation)

  const isSelected = selectedId === annotation.id
  const actualFps = fps || 25 // Fallback to 25 fps

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    selectAnnotation(annotation.id)
  }

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    onDoubleClick?.(annotation)
  }

  // Try to find formation color from shortcuts map
  // Note: shortcuts map is Key -> Context. We need to find by Label/Formation Name unfortunately
  // if we don't store formation info in annotation.
  // Annotation has `label` which is formation name.
  // Ideally annotation should store color or we lookup.
  // For now, let's just pick a color or look up if possible.
  // Optimization: Create a lookup map (Name -> Color) in codeStore or compute it here memoized?
  // Let's just generate a color hash from label for now if not found.

  const color = useMemo(() => {
    // Basic hash to color
    let hash = 0
    for (let i = 0; i < annotation.label.length; i++) {
      hash = annotation.label.charCodeAt(i) + ((hash << 5) - hash)
    }
    const c = (hash & 0x00ffffff).toString(16).toUpperCase()
    return '#' + '00000'.substring(0, 6 - c.length) + c
  }, [annotation.label])

  const left = (annotation.startFrame / actualFps) * zoomLevel
  const width = annotation.endFrame
    ? ((annotation.endFrame - annotation.startFrame) / actualFps) * zoomLevel
    : 10 // Default width for point event (e.g. 10px or based on zoom)

  return (
    <div
      className={cn(
        'absolute h-5 top-1 rounded text-[9px] text-white px-1 overflow-hidden whitespace-nowrap leading-5 select-none cursor-pointer transition-all',
        'hover:brightness-110 hover:shadow-sm',
        isSelected
          ? 'ring-2 ring-white z-10 shadow-md brightness-110'
          : 'opacity-80'
      )}
      style={{
        left: `${left}px`,
        width: `${Math.max(width, 2)}px`, // Min visible width
        backgroundColor: color,
      }}
      title={`${annotation.label} (${annotation.startFrame})${annotation.clipPath ? ' [Clip]' : ''}`}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
    >
      <div className="flex items-center gap-1 overflow-hidden h-full">
        {annotation.clipPath && <Video className="h-3 w-3 shrink-0" />}
        {width > 20 && <span className="truncate">{annotation.label}</span>}
      </div>
    </div>
  )
}
