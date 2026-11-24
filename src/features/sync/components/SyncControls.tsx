import { useEffect, useState } from 'react'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  ChevronsLeft,
  ChevronLeft,
  ChevronRight,
  ChevronsRight,
  Link,
  Save,
  Crosshair,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useTranslation } from 'react-i18next'
import {
  formatDriftRate,
  parseDriftRate,
  roundDriftRate,
} from '@/features/sync/utils/drift'

const SyncInspector = () => {
  const syncOffset = useTrackingStore(state => state.syncOffset)
  const driftRate = useTrackingStore(state => state.driftRate)
  const [relativeTime, setRelativeTime] = useState(0)

  // Base timestamp of the dataset (for normalizing Unix timestamps). Read from
  // the extent so it does not depend on which tracking window is resident.
  const baseTimestamp = useTrackingStore(
    state => state.extent?.startTimestamp ?? 0
  )

  useEffect(() => {
    let id: number
    const update = () => {
      const video = document.querySelector('video')
      if (video) {
        // T_data = (T_video * Drift) + Offset
        const absoluteDataTime = video.currentTime * driftRate + syncOffset
        // Convert to relative time (from start of tracking data)
        const relative = absoluteDataTime - baseTimestamp
        setRelativeTime(relative)
      }
      id = requestAnimationFrame(update)
    }
    update()
    return () => cancelAnimationFrame(id)
  }, [syncOffset, driftRate, baseTimestamp])

  return (
    <span className="w-16 text-end font-mono text-emerald-400">
      {relativeTime.toFixed(2)}s
    </span>
  )
}

export function SyncControls({ className }: { className?: string }) {
  const { t } = useTranslation()
  const syncOffset = useTrackingStore(state => state.syncOffset)
  const setSyncOffset = useTrackingStore(state => state.setSyncOffset)
  const driftRate = useTrackingStore(state => state.driftRate)
  const setDriftRate = useTrackingStore(state => state.setDriftRate)
  const saveSyncParams = useTrackingStore(state => state.saveSyncParams)
  const alignToCurrentVideoTime = useTrackingStore(
    state => state.alignToCurrentVideoTime
  )
  // Base timestamp for normalizing Unix timestamps to relative display
  const baseTimestamp = useTrackingStore(
    state => state.extent?.startTimestamp ?? 0
  )

  // Display offset as relative (offset from tracking data start)
  // relativeOffset = syncOffset - baseTimestamp
  // When baseTimestamp is Unix (e.g., 1699725600), and syncOffset is also Unix,
  // relativeOffset will be small (e.g., 0.5s)
  const relativeOffset = syncOffset - baseTimestamp

  // Local state for input editing to avoid jitter
  const [offsetInput, setOffsetInput] = useState(relativeOffset.toFixed(3))
  const [editingDrift, setEditingDrift] = useState(false)

  useEffect(() => {
    setOffsetInput(relativeOffset.toFixed(3))
  }, [relativeOffset])

  const handleOffsetChange = (val: string) => {
    setOffsetInput(val)
    const num = parseFloat(val)
    if (!isNaN(num)) {
      // Convert relative input back to absolute offset
      setSyncOffset(num + baseTimestamp)
    }
  }

  const adjustOffset = (delta: number) => {
    // Adjusting relative offset = adjusting absolute offset by same delta
    const newOffset = syncOffset + delta
    setSyncOffset(parseFloat(newOffset.toFixed(3)))
  }

  return (
    <div
      className={cn(
        'flex items-center gap-4 bg-panel/90 backdrop-blur border border-border rounded-lg p-2 shadow-xl',
        className
      )}
    >
      {/* Indicator */}
      <div className="me-2 flex items-center gap-2 border-e border-border pe-4">
        <Link className="h-4 w-4 text-emerald-500" />
        <span className="font-semibold text-foreground">{t('sync.title')}</span>

        {/* Inspector: Show T_data */}
        <div className="ms-2 hidden items-center gap-1 text-xs text-foreground-subtle xl:flex">
          <span>{t('sync.dataTime')}</span>
          <SyncInspector />
        </div>
      </div>

      {/* Nudge Controls */}
      <div className="flex items-center gap-1">
        <Label className="me-2 text-muted-foreground">{t('sync.offset')}</Label>

        <Button
          variant="outline"
          size="icon"
          className="h-6 w-6"
          onClick={() => adjustOffset(-1.0)}
          title="-1.0s"
        >
          <ChevronsLeft className="h-3 w-3" />
        </Button>
        <Button
          variant="outline"
          size="icon"
          className="h-6 w-6"
          onClick={() => adjustOffset(-0.1)}
          title="-0.1s"
        >
          <ChevronLeft className="h-3 w-3" />
        </Button>

        <Input
          className="h-6 w-20 text-center font-mono text-xs bg-workspace border-divider-strong"
          value={offsetInput}
          onChange={e => handleOffsetChange(e.target.value)}
        />

        <Button
          variant="outline"
          size="icon"
          className="h-6 w-6"
          onClick={() => adjustOffset(0.1)}
          title="+0.1s"
        >
          <ChevronRight className="h-3 w-3" />
        </Button>
        <Button
          variant="outline"
          size="icon"
          className="h-6 w-6"
          onClick={() => adjustOffset(1.0)}
          title="+1.0s"
        >
          <ChevronsRight className="h-3 w-3" />
        </Button>
      </div>

      {/* Drift Controls (Compact) */}
      {/* Drift Controls */}
      <div className="ms-2 flex items-center gap-1 border-s border-border ps-3">
        <Label className="me-1 text-muted-foreground">{t('sync.drift')}</Label>
        <Button
          variant="outline"
          size="icon"
          className="h-5 w-5"
          onClick={() => setDriftRate(roundDriftRate(driftRate - 0.001))}
          title="-0.001"
        >
          <span className="text-[10px]">-</span>
        </Button>
        {editingDrift ? (
          <Input
            autoFocus
            defaultValue={String(roundDriftRate(driftRate))}
            onFocus={e => e.currentTarget.select()}
            onKeyDown={e => {
              if (e.key === 'Enter') e.currentTarget.blur()
              else if (e.key === 'Escape') {
                // An empty value parses to null, so the blur below keeps the rate.
                e.currentTarget.value = ''
                e.currentTarget.blur()
              }
            }}
            onBlur={e => {
              const rate = parseDriftRate(e.currentTarget.value)
              if (rate !== null) setDriftRate(rate)
              setEditingDrift(false)
            }}
            className="h-6 w-20 px-1 text-center font-mono text-xs bg-workspace border-divider-strong"
          />
        ) : (
          <button
            type="button"
            className="min-w-20 rounded px-1 text-center font-mono text-foreground hover:bg-muted"
            onClick={() => setEditingDrift(true)}
          >
            {formatDriftRate(driftRate)}
          </button>
        )}
        <Button
          variant="outline"
          size="icon"
          className="h-5 w-5"
          onClick={() => setDriftRate(roundDriftRate(driftRate + 0.001))}
          title="+0.001"
        >
          <span className="text-[10px]">+</span>
        </Button>
      </div>

      {/* Reset Action */}
      <div className="ms-auto flex gap-2">
        {/* Sync Now */}
        <Button
          size="sm"
          variant="ghost"
          className="h-7 w-7 px-0 text-muted-foreground hover:text-emerald-400"
          onClick={() => {
            const video = document.querySelector('video')
            if (video) alignToCurrentVideoTime(video.currentTime)
          }}
          title={t('sync.alignTitle')}
        >
          <Crosshair className="h-4 w-4" />
        </Button>

        {/* Save */}
        <Button
          size="sm"
          variant="ghost"
          className="h-7 w-7 px-0 text-muted-foreground hover:text-foreground"
          onClick={() => saveSyncParams()}
          title={t('sync.saveTitle')}
        >
          <Save className="h-4 w-4" />
        </Button>

        {/* Reset */}
        <Button
          size="sm"
          variant="secondary"
          className="h-7 text-xs"
          onClick={() => {
            // Reset to aligned state: relative offset = 0
            setSyncOffset(baseTimestamp)
            setDriftRate(1.0)
            setTimeout(() => saveSyncParams(), 100) // Auto-save on reset
          }}
        >
          {t('sync.reset')}
        </Button>
      </div>
    </div>
  )
}
