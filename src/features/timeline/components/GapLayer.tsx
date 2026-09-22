import { useTrackingStore } from '@/shared/stores/trackingStore'
import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { trackingGapToVideoInterval } from './gapTime'

interface GapLayerProps {
  zoomLevel: number // pixels per second
  duration: number
  height?: number | string
}

export const GapLayer = memo(function GapLayer({
  zoomLevel,
  duration,
  height = '100%',
}: GapLayerProps) {
  const { t } = useTranslation()
  const gaps = useTrackingStore(state => state.gaps)
  const syncOffset = useTrackingStore(state => state.syncOffset)
  const driftRate = useTrackingStore(state => state.driftRate)

  if (!gaps || gaps.length === 0) return null

  return (
    <div
      className="pointer-events-none absolute start-0 top-0 z-0 w-full"
      style={{ height }}
    >
      {gaps.map((gap, index) => {
        const interval = trackingGapToVideoInterval(
          gap.start,
          gap.end,
          syncOffset,
          driftRate,
          duration
        )
        if (!interval) return null
        const startPx = interval.start * zoomLevel
        const endPx = interval.end * zoomLevel
        const widthPx = Math.max(endPx - startPx, 1) // Ensure at least 1px visible

        // Color based on gap type
        // 'MACRO' -> Red (System Failure)
        // 'MINOR' -> Yellow/Orange (Glitch)
        // 'MICRO' -> Hidden (Interpolated)

        // However, backend only returns MACRO and MINOR usually, logic filters MICRO?
        // Let's assume we show what we get.

        let bgColor = 'rgba(239, 68, 68, 0.3)' // Red-500 30%
        let borderColor = 'rgba(239, 68, 68, 0.8)'

        const isMinor = gap.gap_type === 'MINOR'
        if (isMinor) {
          bgColor = 'rgba(234, 179, 8, 0.3)' // Yellow-500 30%
          borderColor = 'rgba(234, 179, 8, 0.8)'
        }
        const kind = t(isMinor ? 'timeline.gap.minor' : 'timeline.gap.macro')

        return (
          <div
            key={`${gap.start}-${index}`}
            className="absolute inset-y-0 border-x border-dashed"
            style={{
              left: `${startPx}px`,
              width: `${widthPx}px`,
              backgroundColor: bgColor,
              borderColor: borderColor,
            }}
            title={t('timeline.gap.title', {
              kind,
              start: interval.start.toFixed(2),
              end: interval.end.toFixed(2),
            })}
          />
        )
      })}
    </div>
  )
})
