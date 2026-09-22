import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'

interface PlayheadProps {
  zoomLevel: number
}

export function Playhead({ zoomLevel }: PlayheadProps) {
  const currentFrame = usePlaybackStore(state => state.currentFrame)
  const frameIndex = usePlaybackStore(state => state.frameIndex)

  // Position = (currentFrame / fps) * zoomLevel
  const left = presentationTimeOfFrame(frameIndex, currentFrame) * zoomLevel

  // Possible optimization: useRef for direct DOM manipulation if performance issue
  // with frequent React renders. But standard React render usually fine for < 60fps UI updates.
  // PlaybackStore updates quite often.

  return (
    <div
      className="absolute top-0 bottom-0 w-px bg-red-500 z-50 pointer-events-none"
      style={{
        left: `${left}px`,
        transform: 'translateX(-50%)', // Center line on time
      }}
    >
      {/* Head triangle */}
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-0 h-0 border-l-[5px] border-l-transparent border-r-[5px] border-r-transparent border-t-8 border-t-red-500" />

      {/* Full height line */}
      <div className="h-full w-full bg-red-500 opacity-50" />
    </div>
  )
}
