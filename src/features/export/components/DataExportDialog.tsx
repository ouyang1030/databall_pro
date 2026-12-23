import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Dialog, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import { AdaptiveDialogContent } from '@/shared/components/AdaptiveDialog'
import { save } from '@tauri-apps/plugin-dialog'
import { useProjectStore } from '@/shared/stores/projectStore'
import {
  commands,
  type DataExportRows,
  type Project,
} from '@/lib/tauri-bindings'
import type { Annotation } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { toast } from 'sonner'
import { FileJson, Loader2 } from 'lucide-react'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'
import { filterCount } from '@/features/timeline/utils/timelineFilter'
import { useExportGroups } from '../hooks/useExportGroups'
import { useExportSelection } from '../hooks/useExportSelection'
import { clockText } from '../utils/annotationSelection'
import { focusDialog } from '../utils/focusDialog'
import { ExportAnnotations } from './ExportAnnotations'

interface DataExportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** What a file holds: one row per annotation, video frame, event or tracking frame. */
type ExportTable =
  | 'annotation_list'
  | 'annotations_only'
  | 'provider_events'
  | 'fused'
type FileType = 'csv' | 'json'

const FILE_SUFFIX: Record<ExportTable, string> = {
  annotation_list: '_annotation_list',
  annotations_only: '_annotations',
  provider_events: '_event_data',
  fused: '_fused',
}

export function DataExportDialog({
  open,
  onOpenChange,
}: DataExportDialogProps) {
  const { t } = useTranslation()
  const project = useProjectStore(state => state.currentProject)
  const [isExporting, setIsExporting] = useState(false)
  return (
    <Dialog open={open} onOpenChange={isExporting ? undefined : onOpenChange}>
      <AdaptiveDialogContent
        preferredWidth={680}
        aria-describedby={undefined}
        className="outline-none"
        onOpenAutoFocus={focusDialog}
        header={
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FileJson className="size-5" />
              {t('header.dataExport')}
            </DialogTitle>
          </DialogHeader>
        }
      >
        {/* Mounted per opening and project, so no choice outlives either. */}
        {open && project && (
          <DataExport
            key={project.id}
            project={project}
            isExporting={isExporting}
            onExportingChange={setIsExporting}
            onClose={() => onOpenChange(false)}
          />
        )}
      </AdaptiveDialogContent>
    </Dialog>
  )
}

function DataExport({
  project,
  isExporting,
  onExportingChange,
  onClose,
}: {
  project: Project
  isExporting: boolean
  onExportingChange: (exporting: boolean) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const selection = useExportSelection(project.id)
  const groups = useExportGroups(selection.scope, selection.annotations)
  const fps = usePlaybackStore(state => state.fps)
  const frameIndex = usePlaybackStore(state => state.frameIndex)
  // The frame count the player itself uses: exact from the PTS frame index
  // when there is one, `ceil(duration * fps)` otherwise. Before the video is
  // loaded there is none, and `fps` is a guess.
  const totalFrames = usePlaybackStore(state => state.totalFrames)
  const hasVideo = totalFrames > 0 && fps > 0
  const [dataRows, setDataRows] = useState<DataExportRows | null>(null)
  const [isUnreadable, setIsUnreadable] = useState(false)
  const [picked, setPicked] = useState<ExportTable | null>(null)
  const [fileType, setFileType] = useState<FileType>('csv')

  useEffect(() => {
    let isCurrent = true
    void commands.loadDataExportRows(project.projectDir).then(result => {
      if (!isCurrent) return
      if (result.status === 'ok') return setDataRows(result.data)
      logger.error('Failed to count the export rows', { error: result.error })
      setIsUnreadable(true)
    })
    return () => {
      isCurrent = false
    }
  }, [project.projectDir])

  const tables: {
    table: ExportTable
    name: string
    rows: number
    /** Why it cannot be exported. */
    reason?: string
  }[] = [
    {
      table: 'annotation_list',
      name: t('export.annotationList'),
      rows: selection.chosen.length,
      reason:
        selection.counts.all === 0
          ? t('export.unavailable.noAnnotations')
          : hasVideo
            ? undefined
            : t('export.unavailable.noVideo'),
    },
    {
      table: 'annotations_only',
      name: t('export.annotationsOnly'),
      rows: totalFrames,
      reason: hasVideo ? undefined : t('export.unavailable.noVideo'),
    },
    {
      table: 'provider_events',
      name: t('export.providerEvents'),
      rows: dataRows?.providerEvents ?? 0,
    },
    {
      table: 'fused',
      name: t('export.fused'),
      rows: dataRows?.trackingFrames ?? 0,
      reason: isUnreadable
        ? t('export.unavailable.unreadable')
        : !dataRows
          ? t('export.unavailable.loading')
          : dataRows.trackingFrames === 0
            ? t('export.unavailable.noTracking')
            : undefined,
    },
  ]
  const offered = tables.filter(
    ({ table, rows }) => table !== 'provider_events' || rows > 0
  )
  const ready = offered.filter(({ reason }) => !reason)
  const active = ready.find(({ table }) => table === picked) ?? ready[0]
  const canExport = !!active && active.rows > 0

  const index = frameIndex ?? { fps, count: 0, ptsMs: [] }
  const timeOf = (annotation: Annotation) => {
    const at = (frame: number) =>
      clockText(presentationTimeOfFrame(index, frame))
    const { startFrame, endFrame } = annotation
    return endFrame !== null && endFrame > startFrame
      ? `${at(startFrame)} – ${at(endFrame)}`
      : at(startFrame)
  }

  const exportTable = (table: ExportTable, outputPath: string) => {
    const { projectDir } = project
    switch (table) {
      case 'annotation_list':
        return commands.exportAnnotationList(
          projectDir,
          outputPath,
          selection.chosen.map(a => a.id),
          fps
        )
      case 'annotations_only':
        return commands.exportAnnotationsOnly(
          projectDir,
          outputPath,
          totalFrames,
          fps
        )
      case 'provider_events':
        return commands.exportProviderData(projectDir, outputPath, 'events')
      case 'fused':
        return commands.exportFusedData(projectDir, outputPath, fps)
    }
  }

  const handleExport = async () => {
    if (!canExport) return
    const outputPath = await save({
      defaultPath: `${project.name.replace(/\s+/g, '_')}${FILE_SUFFIX[active.table]}.${fileType}`,
      filters: [
        {
          name: t(
            fileType === 'json' ? 'export.filterJson' : 'export.filterCsv'
          ),
          extensions: [fileType],
        },
      ],
    }).catch((error: unknown) => {
      logger.error('Failed to select path', { error })
      toast.error(t('export.pathError'))
      return null
    })
    if (!outputPath) return

    onExportingChange(true)
    try {
      const result = await exportTable(active.table, outputPath)
      if (result.status === 'error') {
        // An annotation was deleted in another window: the list shows it.
        throw new Error(
          active.table === 'annotation_list' && result.error.type === 'NotFound'
            ? t('export.listChanged')
            : result.error.message
        )
      }
      toast.success(t('export.success'), {
        description: `${t('export.savedTo')} ${outputPath}`,
      })
      if (
        result.data &&
        'droppedAnnotations' in result.data &&
        result.data.droppedAnnotations > 0
      ) {
        toast.warning(
          t('export.droppedAnnotations', {
            count: result.data.droppedAnnotations,
          })
        )
      }
      onClose()
    } catch (error) {
      logger.error('Export failed', { error })
      toast.error(t('export.failed'), {
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      onExportingChange(false)
    }
  }

  return (
    <div className="grid min-w-0 gap-4">
      <fieldset
        disabled={isExporting}
        className="grid gap-1"
        aria-label={t('export.format')}
      >
        {offered.map(({ table, name, rows, reason }) => (
          <label
            key={table}
            className="group flex items-baseline gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-panel-hover has-checked:bg-panel-raised has-disabled:opacity-60"
          >
            <input
              type="radio"
              name="export-table"
              className="self-center"
              checked={active?.table === table}
              disabled={!!reason}
              onChange={() => setPicked(table)}
            />
            <span className="font-medium">{name}</span>
            <span className="flex min-w-0 flex-1 items-baseline gap-2 text-xs text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-has-focus-visible:opacity-100">
              <span className="min-w-0">{t(`export.unit.${table}`)}</span>
              <span className="ms-auto shrink-0 tabular-nums">
                {reason ?? t('export.rows', { count: rows })}
              </span>
            </span>
          </label>
        ))}
      </fieldset>

      {active?.table === 'annotation_list' ? (
        <ExportAnnotations
          selection={selection}
          groups={groups}
          timeOf={timeOf}
          disabled={isExporting}
        />
      ) : (
        // Only a filter in use could be taken to narrow this file.
        active &&
        filterCount(selection.filter) > 0 && (
          <p className="text-xs text-muted-foreground">
            {t('export.wholeTable')}
          </p>
        )
      )}

      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="me-auto text-xs tabular-nums text-muted-foreground">
          {active && t('export.rows', { count: active.rows })}
        </span>
        <Select
          value={fileType}
          disabled={isExporting}
          onValueChange={value => setFileType(value as FileType)}
        >
          <SelectTrigger aria-label={t('export.fileType')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="csv">CSV</SelectItem>
            <SelectItem value="json">JSON</SelectItem>
          </SelectContent>
        </Select>
        <Button onClick={handleExport} disabled={!canExport || isExporting}>
          {isExporting && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
          {t(isExporting ? 'export.exporting' : 'export.exportButton')}
        </Button>
      </div>
    </div>
  )
}
