import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Download, Film, Loader2 } from 'lucide-react'
import { usePitchExportStore } from '../stores/usePitchExportStore'
import {
  computeTimeRange,
  type AnimationExportProgress,
} from '../utils/animationExport'

interface PitchAnimationExportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  currentTime: number
  maxDuration: number
  progress: AnimationExportProgress | null
  onExport: (options: {
    beforeSec: number
    afterSec: number
    fps: number
  }) => Promise<boolean>
  /** Aborts an in-flight render. Encoding is past the point of no return. */
  onCancel: () => void
}

export function PitchAnimationExportDialog({
  open,
  onOpenChange,
  currentTime,
  maxDuration,
  progress,
  onExport,
  onCancel,
}: PitchAnimationExportDialogProps) {
  const { t } = useTranslation()
  const beforeSec = usePitchExportStore(state => state.beforeSec)
  const afterSec = usePitchExportStore(state => state.afterSec)
  const fps = usePitchExportStore(state => state.fps)
  const [isSubmitting, setIsSubmitting] = useState(false)

  const timeRange = computeTimeRange(
    currentTime,
    maxDuration,
    beforeSec,
    afterSec
  )
  const isExporting = isSubmitting || progress !== null
  const progressPercent =
    progress && progress.total > 0
      ? Math.round((progress.completed / progress.total) * 100)
      : 0

  const handleBeforeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number.parseFloat(e.target.value)
    if (!Number.isNaN(val)) {
      usePitchExportStore.getState().setBeforeSec(val)
    }
  }

  const handleAfterChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number.parseFloat(e.target.value)
    if (!Number.isNaN(val)) {
      usePitchExportStore.getState().setAfterSec(val)
    }
  }

  const handleFpsChange = (val: string) => {
    usePitchExportStore.getState().setFps(Number.parseInt(val, 10))
  }

  const handleExport = async () => {
    setIsSubmitting(true)
    try {
      const completed = await onExport({ beforeSec, afterSec, fps })
      if (completed) onOpenChange(false)
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={nextOpen => {
        if (!isExporting) onOpenChange(nextOpen)
      }}
    >
      <DialogContent className="sm:max-w-md bg-panel border-border text-foreground">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <Film className="h-4 w-4 text-primary" />
            {t('pitch.exportDialog.title')}
          </DialogTitle>
        </DialogHeader>

        <div className="grid gap-4 py-3 text-sm">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label
                htmlFor="before-sec"
                className="text-xs text-muted-foreground"
              >
                {t('pitch.exportDialog.beforeSec')}
              </Label>
              <Input
                id="before-sec"
                type="number"
                step="0.5"
                min="0.5"
                max="15"
                value={beforeSec}
                onChange={handleBeforeChange}
                disabled={isExporting}
                className="h-8"
              />
            </div>
            <div className="space-y-1.5">
              <Label
                htmlFor="after-sec"
                className="text-xs text-muted-foreground"
              >
                {t('pitch.exportDialog.afterSec')}
              </Label>
              <Input
                id="after-sec"
                type="number"
                step="0.5"
                min="0.5"
                max="15"
                value={afterSec}
                onChange={handleAfterChange}
                disabled={isExporting}
                className="h-8"
              />
            </div>
          </div>

          <div className="rounded-md bg-muted/40 p-2.5 text-xs text-muted-foreground flex justify-between items-center">
            <span>
              {t('pitch.exportDialog.range', {
                start: timeRange.startTime.toFixed(1),
                end: timeRange.endTime.toFixed(1),
              })}
            </span>
            <span className="font-medium text-foreground">
              {t('pitch.exportDialog.totalDuration', {
                duration: timeRange.duration.toFixed(1),
              })}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">
                {t('pitch.exportDialog.outputFormat')}
              </Label>
              <div className="flex h-8 items-center rounded-md border border-input bg-muted/30 px-3 text-xs">
                H.264 MP4
              </div>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">
                {t('pitch.exportDialog.fps')}
              </Label>
              <Select
                value={String(fps)}
                onValueChange={handleFpsChange}
                disabled={isExporting}
              >
                <SelectTrigger className="h-8">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="15">
                    15 FPS ({t('pitch.exportDialog.fps15')})
                  </SelectItem>
                  <SelectItem value="20">
                    20 FPS ({t('pitch.exportDialog.fps20')})
                  </SelectItem>
                  <SelectItem value="30">
                    30 FPS ({t('pitch.exportDialog.fps30')})
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {isExporting && (
            <div className="space-y-2 py-1">
              <div className="flex items-center gap-2 text-xs text-primary">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>
                  {progress?.phase === 'encode'
                    ? t('pitch.exportDialog.encoding')
                    : progress
                      ? t('pitch.exportDialog.rendering', {
                          current: progress.completed,
                          total: progress.total,
                        })
                      : t('pitch.exportDialog.preparing')}
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary transition-[width]"
                  style={{
                    width:
                      progress?.phase === 'encode'
                        ? '100%'
                        : `${progressPercent}%`,
                  }}
                />
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          {/* Rendering is hundreds of frames of synchronous canvas work, so it
              needs a way out. Once FFmpeg is spawned there is nothing to stop. */}
          {isExporting && progress?.phase !== 'encode' && (
            <Button
              size="sm"
              variant="outline"
              onClick={onCancel}
              className="text-xs"
            >
              {t('pitch.exportDialog.cancel')}
            </Button>
          )}
          <Button
            size="sm"
            onClick={() => void handleExport()}
            disabled={isExporting}
            className="gap-1.5 text-xs"
          >
            {isExporting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            {t('pitch.exportDialog.saveFile')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
