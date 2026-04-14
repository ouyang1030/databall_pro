import type { Annotation } from '@/lib/bindings'
import { useMemo } from 'react'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { cn } from '@/lib/utils'
import { getContrastColor } from '@/lib/color-contrast'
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

  // Look up the real button color from codeWindowStore by matching label.
  // Falls back to a stable hash-based color if no matching button is found.
  const buttons = useCodeWindowStore(state => state.layout?.buttons)
  const color = useMemo(() => {
    const match = buttons?.find(b => b.label === annotation.label)
    if (match) return match.color

    // Fallback: deterministic hash color from label
    let hash = 0
    for (let i = 0; i < annotation.label.length; i++) {
      hash = annotation.label.charCodeAt(i) + ((hash << 5) - hash)
    }
    const c = (hash & 0x00ffffff).toString(16).toUpperCase()
    return '#' + '00000'.substring(0, 6 - c.length) + c
  }, [annotation.label, buttons])

  const left = (annotation.startFrame / actualFps) * zoomLevel
  const width = annotation.endFrame
    ? ((annotation.endFrame - annotation.startFrame) / actualFps) * zoomLevel
    : 10 // Default width for point event (e.g. 10px or based on zoom)

  return (
    <div
      className={cn(
        'absolute h-5 top-1 rounded text-[9px] px-1 overflow-hidden whitespace-nowrap leading-5 select-none cursor-pointer transition-all',
        'hover:brightness-110 hover:shadow-sm',
        isSelected
          ? 'ring-2 ring-white z-10 shadow-md brightness-110'
          : 'opacity-80'
      )}
      style={{
        left: `${left}px`,
        width: `${Math.max(width, 2)}px`, // Min visible width
        backgroundColor: color,
        color: getContrastColor(color),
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
