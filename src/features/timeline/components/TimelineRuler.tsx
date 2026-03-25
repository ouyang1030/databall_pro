import { useRef, useCallback } from 'react'
import { usePlaybackStore } from '@/shared/stores/playbackStore'

interface TimelineRulerProps {
  zoomLevel: number // pixels per second
  duration: number
}

export function TimelineRuler({ zoomLevel, duration }: TimelineRulerProps) {
  const rulerRef = useRef<HTMLDivElement>(null)
  const seekToFrame = usePlaybackStore(state => state.seekToFrame)
  const fps = usePlaybackStore(state => state.fps)

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (!rulerRef.current) return
      // Calculate time from position: (offsetX + scrollLeft) / zoomLevel
      // Note: If this component is inside the scroll container, offsetX is relative to viewport?
      // We usually put Ruler inside the scroll content, so e.nativeEvent.offsetX works better relative to target.
      // However, for precise dragging, we might use clientX.

      // Let's assume Ruler is WIDTH = duration * zoomLevel.
      const clickX = e.nativeEvent.offsetX
      const time = clickX / zoomLevel
      const frame = Math.floor(time * (fps || 30))

      seekToFrame(frame)
    },
    [zoomLevel, fps, seekToFrame]
  )

  // Generate ticks
  // Basic logic: Tick every 1 second if zoom is high, every 5s/10s if low.
  const tickInterval = zoomLevel > 50 ? 1 : zoomLevel > 10 ? 5 : 10
  const ticks = []
  const totalWidth = duration * zoomLevel

  for (let t = 0; t <= duration; t += tickInterval) {
    const left = t * zoomLevel
    ticks.push(
      <div
        key={t}
        className="absolute top-0 bottom-0 border-l border-zinc-700 text-[10px] text-zinc-500 pl-1 select-none pointer-events-none"
        style={{ left }}
      >
        <span className="block mt-1">{formatTimeCompact(t)}</span>
        <div className="h-full w-px bg-zinc-700" />
      </div>
    )
  }

  return (
    <div
      ref={rulerRef}
      className="relative h-8 bg-zinc-900 border-b border-zinc-800 cursor-pointer hover:bg-zinc-800/50 transition-colors"
      style={{ width: `${totalWidth}px` }}
      onMouseDown={handleMouseDown}
    >
      {ticks}
    </div>
  )
}

function formatTimeCompact(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}
