import { useRef, type ReactNode } from 'react'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { frameOfTime } from '@/features/vfx/lib/frameNav'

interface TimelineRulerProps {
  zoomLevel: number // pixels per second
  duration: number
  children?: ReactNode
}

export function TimelineRuler({
  zoomLevel,
  duration,
  children,
}: TimelineRulerProps) {
  const rulerRef = useRef<HTMLDivElement>(null)
  const seekToFrame = usePlaybackStore(state => state.seekToFrame)
  const frameIndex = usePlaybackStore(state => state.frameIndex)

  const handleMouseDown = (e: React.MouseEvent) => {
    if (!rulerRef.current) return
    if (e.button !== 0) return
    const clickX = e.clientX - rulerRef.current.getBoundingClientRect().left
    const time = clickX / zoomLevel
    const frame = frameOfTime(frameIndex, time)

    seekToFrame(frame)
  }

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
        className="absolute top-0 bottom-0 border-l border-divider-strong text-[10px] text-foreground-subtle pl-1 select-none pointer-events-none"
        style={{ left }}
      >
        <span className="block mt-1">{formatTimeCompact(t)}</span>
        <div className="h-full w-px bg-panel-active" />
      </div>
    )
  }

  return (
    <div
      ref={rulerRef}
      className="relative h-8 bg-panel border-b border-border cursor-pointer hover:bg-panel-hover/50 transition-colors"
      style={{ width: `${totalWidth}px` }}
      onMouseDown={handleMouseDown}
    >
      {ticks}
      {children}
    </div>
  )
}

function formatTimeCompact(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}
