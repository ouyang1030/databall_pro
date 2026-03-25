import { useTrackingStore } from '@/shared/stores/trackingStore'
import { memo } from 'react'

interface GapLayerProps {
  zoomLevel: number // pixels per second
  height?: number | string
}

export const GapLayer = memo(function GapLayer({
  zoomLevel,
  height = '100%',
}: GapLayerProps) {
  const gaps = useTrackingStore(state => state.gaps)

  if (!gaps || gaps.length === 0) return null

  return (
    <div
      className="absolute top-0 left-0 w-full pointer-events-none z-0"
      style={{ height }}
    >
      {gaps.map((gap, index) => {
        const startPx = gap.start * zoomLevel
        const endPx = gap.end * zoomLevel
        const widthPx = Math.max(endPx - startPx, 1) // Ensure at least 1px visible

        // Color based on gap type
        // 'MACRO' -> Red (System Failure)
        // 'MINOR' -> Yellow/Orange (Glitch)
        // 'MICRO' -> Hidden (Interpolated)

        // However, backend only returns MACRO and MINOR usually, logic filters MICRO?
        // Let's assume we show what we get.

        let bgColor = 'rgba(239, 68, 68, 0.3)' // Red-500 30%
        let borderColor = 'rgba(239, 68, 68, 0.8)'

        if (gap.gap_type === 'MINOR') {
          bgColor = 'rgba(234, 179, 8, 0.3)' // Yellow-500 30%
          borderColor = 'rgba(234, 179, 8, 0.8)'
        }

        return (
          <div
            key={`${gap.start}-${index}`}
            className="absolute top-0 bottom-0 border-l border-r border-dashed"
            style={{
              left: `${startPx}px`,
              width: `${widthPx}px`,
              backgroundColor: bgColor,
              borderColor: borderColor,
            }}
            title={`${gap.gap_type} GAP: ${gap.start.toFixed(2)}s - ${gap.end.toFixed(2)}s`}
          />
        )
      })}
    </div>
  )
})
