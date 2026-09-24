import { useTranslation } from 'react-i18next'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'

// Helper to format timestamp
function formatTimestamp(seconds: number): string {
  if (!seconds && seconds !== 0) return '00:00:00.000'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  const f = Math.floor((seconds % 1) * 1000) // ms for high precision display

  const hStr = h.toString().padStart(2, '0')
  const mStr = m.toString().padStart(2, '0')
  const sStr = s.toString().padStart(2, '0')
  const fStr = f.toString().padStart(3, '0')

  return `${hStr}:${mStr}:${sStr}.${fStr}`
}

export function StatusBar() {
  const { t } = useTranslation()
  const currentFrame = usePlaybackStore(state => state.currentFrame)
  const fps = usePlaybackStore(state => state.fps)
  const frameIndex = usePlaybackStore(state => state.frameIndex)
  const isVideoLoaded = usePlaybackStore(state => state.isVideoLoaded)
  const playbackSpeed = usePlaybackStore(state => state.playbackSpeed)
  const annotationCount = useAnnotationStore(state => state.annotations.length)

  const currentTime = presentationTimeOfFrame(frameIndex, currentFrame)

  return (
    <div className="flex h-6 w-full shrink-0 items-center justify-between border-t border-border bg-app-chrome px-3 text-xs">
      {/* Left side - playback info */}
      <div className="flex items-center gap-4">
        <span className="font-mono text-blue-500 min-w-[5ch]">
          {t('statusBar.frame')} {isVideoLoaded ? currentFrame : '—'}
        </span>
        <span className="font-mono text-muted-foreground min-w-[12ch]">
          {isVideoLoaded ? formatTimestamp(currentTime) : '00:00:00.000'}
        </span>
        <span className="font-mono text-foreground-subtle">
          {t('statusBar.state')}{' '}
          {isVideoLoaded
            ? t('statusBar.loaded', { fps })
            : t('statusBar.noVideo')}
        </span>
        <span className="font-mono text-foreground-subtle">
          {t('statusBar.speed')} {playbackSpeed}x
        </span>
      </div>

      {/* Right side - project info */}
      <div className="flex items-center gap-4">
        <span className="text-muted-foreground">
          {t('statusBar.annotations')} {annotationCount}
        </span>
        <span className="text-foreground-subtle">
          {t('statusBar.autoSaved')}
        </span>
      </div>
    </div>
  )
}
