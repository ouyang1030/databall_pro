import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { save } from '@tauri-apps/plugin-dialog'
import { useProjectStore } from '@/shared/stores/projectStore'
import { commands } from '@/lib/tauri-bindings'
import { toast } from 'sonner'
import { Folder, Loader2 } from 'lucide-react'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'

interface DataExportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

type ExportMode = 'fused' | 'provider_events' | 'annotations_only'
type FileType = 'csv' | 'json'

export function DataExportDialog({
  open,
  onOpenChange,
}: DataExportDialogProps) {
  const { t } = useTranslation()
  const [isExporting, setIsExporting] = useState(false)
  const [outputPath, setOutputPath] = useState<string>('')
  const [format, setFormat] = useState<ExportMode>('fused')
  const [fileType, setFileType] = useState<FileType>('csv')

  // The dialog stays mounted between openings, so a path chosen for an
  // earlier export — possibly in another project — would otherwise still be
  // armed. The parent opens it by setting `open`, which Radix does not report
  // through `onOpenChange`; compare against the previous render instead.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setOutputPath('')
  }

  const currentProject = useProjectStore(state => state.currentProject)
  const fps = usePlaybackStore(state => state.fps)
  // The frame count the player itself uses: exact from the PTS frame index
  // when there is one, `ceil(duration * fps)` otherwise.
  const totalFrames = usePlaybackStore(state => state.totalFrames)
  const providerAnalysis = useTrackingStore(state => state.providerAnalysis)
  // Gate on events, not on the dataset: CSV import activates a provider
  // dataset but produces no canonical events, so keying off the dataset
  // offered an Event Data export that could only ever write an empty file.
  const hasProviderEvents = (providerAnalysis?.events.length ?? 0) > 0
  const activeFormat =
    format === 'provider_events' && !hasProviderEvents ? 'fused' : format

  const handleSelectPath = async () => {
    try {
      if (!currentProject) return

      const suffixByFormat: Record<ExportMode, string> = {
        fused: `_fused.${fileType}`,
        provider_events: `_event_data.${fileType}`,
        annotations_only: `_annotations.${fileType}`,
      }
      const suffix = suffixByFormat[activeFormat]
      const suggestedName = `${currentProject.name.replace(/\s+/g, '_')}${suffix}`

      const filterName =
        fileType === 'json'
          ? t('export.filterJson', 'JSON file')
          : t('export.filterCsv', 'CSV file')
      const path = await save({
        filters: [
          {
            name: filterName,
            extensions: [fileType],
          },
        ],
        defaultPath: suggestedName,
      })

      if (path) {
        setOutputPath(path)
      }
    } catch (error) {
      console.error('Failed to select path:', error)
      toast.error(t('export.pathError', 'Failed to select output path'))
    }
  }

  const handleExport = async () => {
    if (!currentProject || !outputPath) return

    setIsExporting(true)
    try {
      let droppedAnnotations = 0
      const result = await (async () => {
        if (activeFormat === 'fused') {
          const fused = await commands.exportFusedData(
            currentProject.projectDir,
            outputPath,
            fps
          )
          if (fused.status === 'ok') {
            droppedAnnotations = fused.data.droppedAnnotations
          }
          return fused
        }
        if (activeFormat === 'provider_events') {
          return commands.exportProviderData(
            currentProject.projectDir,
            outputPath,
            'events'
          )
        }
        if (totalFrames <= 0 || fps <= 0) {
          throw new Error(
            t(
              'export.invalidVideoTiming',
              'Invalid video duration or FPS for frame calculation'
            )
          )
        }
        return commands.exportAnnotationsOnly(
          currentProject.projectDir,
          outputPath,
          totalFrames,
          fps
        )
      })()
      if (result.status === 'error') {
        throw new Error(result.error.message)
      }

      toast.success(t('export.success', 'Data exported successfully'), {
        description: `${t('export.savedTo', 'Saved to')} ${outputPath}`,
      })
      if (droppedAnnotations > 0) {
        toast.warning(
          t('export.droppedAnnotations', {
            count: droppedAnnotations,
            defaultValue:
              '{{count}} annotations fall outside the tracking data and are not in the file',
          })
        )
      }
      onOpenChange(false)
    } catch (error) {
      console.error('Export failed:', error)
      toast.error(t('export.failed', 'Export failed'), {
        description: String(error),
      })
    } finally {
      setIsExporting(false)
    }
  }

  // Reset output path when file type changes
  const handleFileTypeChange = (v: string) => {
    setFileType(v as FileType)
    setOutputPath('')
  }

  // Reset output path when format changes
  const handleFormatChange = (v: string) => {
    setFormat(v as ExportMode)
    setOutputPath('')
  }

  return (
    <Dialog open={open} onOpenChange={isExporting ? undefined : onOpenChange}>
      <DialogContent className="sm:max-w-[425px]">
        <DialogHeader>
          <DialogTitle>{t('export.title', 'Export Data')}</DialogTitle>
          <DialogDescription>
            {t(
              'export.description',
              'Export data to CSV or JSON. Choose "Fused Data" for tracking + annotations, or "Annotations Only" for a simple frame-by-frame annotation list.'
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-4">
          <div className="grid gap-2">
            <Label>{t('export.format', 'Export Format')}</Label>
            <Select value={activeFormat} onValueChange={handleFormatChange}>
              <SelectTrigger>
                <SelectValue
                  placeholder={t('export.selectFormat', 'Select format')}
                />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="fused">
                  {t('export.fused', 'Fused Data (Tracking + Annotations)')}
                </SelectItem>
                {hasProviderEvents && (
                  <SelectItem value="provider_events">
                    {t('export.providerEvents', 'Event Data')}
                  </SelectItem>
                )}
                <SelectItem value="annotations_only">
                  {t(
                    'export.annotationsOnly',
                    'Annotations Only (Video Frames)'
                  )}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-2">
            <Label>{t('export.fileType', 'File Type')}</Label>
            <Select value={fileType} onValueChange={handleFileTypeChange}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="csv">CSV (.csv)</SelectItem>
                <SelectItem value="json">JSON (.json)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-2">
            <Label>{t('export.outputFile', 'Output File')}</Label>
            <div className="flex gap-2">
              <Input
                value={outputPath}
                readOnly
                placeholder={t(
                  'export.selectLocation',
                  'Select output location...'
                )}
                className="flex-1"
              />
              <Button
                variant="outline"
                size="icon"
                onClick={handleSelectPath}
                disabled={isExporting}
                aria-label={t('export.selectPathAria', 'Select output path')}
              >
                <Folder className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isExporting}
          >
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button onClick={handleExport} disabled={!outputPath || isExporting}>
            {isExporting && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
            {isExporting
              ? t('export.exporting', 'Exporting...')
              : t('export.exportButton', `Export ${fileType.toUpperCase()}`)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
