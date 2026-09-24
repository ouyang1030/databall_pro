import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

import { Progress } from '@/components/ui/progress'
import { Loader2, Video, AlertCircle } from 'lucide-react'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'
import { commands } from '@/lib/tauri-bindings'
import { toast } from 'sonner'
import { save } from '@tauri-apps/plugin-dialog'
import { logger } from '@/lib/logger'

/** Filtered Select with a count badge per option — used for both
 *  Category and Subcategory pickers in this dialog. */
function CountedSelect({
  value,
  onValueChange,
  allLabel,
  allCount,
  options,
  counts,
  disabled,
}: {
  value: string
  onValueChange: (v: string) => void
  allLabel: string
  /** Optional count shown next to the "all" option. Hidden when undefined. */
  allCount?: number
  options: string[]
  counts: Map<string, number>
  disabled?: boolean
}) {
  return (
    <div className="space-y-1.5">
      <Select value={value} onValueChange={onValueChange} disabled={disabled}>
        <SelectTrigger className="w-full bg-panel border-border text-foreground focus:ring-indigo-500/20 disabled:opacity-50">
          <SelectValue placeholder={allLabel} />
        </SelectTrigger>
        <SelectContent className="bg-panel border-border">
          <SelectItem
            value="all"
            className="focus:bg-panel-hover focus:text-foreground"
          >
            <span className="flex items-center justify-between w-full">
              <span>{allLabel}</span>
              {allCount !== undefined && (
                <span className="text-xs text-foreground-subtle ms-2">
                  {allCount}
                </span>
              )}
            </span>
          </SelectItem>
          {options.map(o => (
            <SelectItem
              key={o}
              value={o}
              className="focus:bg-panel-hover focus:text-foreground"
            >
              <span className="flex items-center justify-between w-full min-w-[120px]">
                <span>{o}</span>
                <span className="text-xs text-foreground-subtle ms-2">
                  {counts.get(o) ?? 0}
                </span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

interface VideoExportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function VideoExportDialog({
  open,
  onOpenChange,
}: VideoExportDialogProps) {
  const { t } = useTranslation()
  const currentProject = useProjectStore(state => state.currentProject)
  const annotations = useAnnotationStore(state => state.annotations)
  const frameIndex = usePlaybackStore(state => state.frameIndex)
  const generateClipForAnnotation = useAnnotationStore(
    state => state.generateClipForAnnotation
  )

  const [selectedCategory, setSelectedCategory] = useState<string>('all')
  const [selectedSubcategory, setSelectedSubcategory] = useState<string>('all')
  const [isGenerating, setIsGenerating] = useState(false)
  const [isMerging, setIsMerging] = useState(false)
  const [progress, setProgress] = useState(0)
  const cancelRequested = useRef(false)

  // Start every opening from a clean filter and progress. The parent opens
  // the dialog by setting `open` directly, so Radix never reports the opening
  // through `onOpenChange`; compare against the previous render instead.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setSelectedCategory('all')
      setSelectedSubcategory('all')
      setProgress(0)
    }
  }
  const isBusy = isGenerating || isMerging

  // Get unique categories and subcategories
  const categories = Array.from(
    new Set(annotations.map(a => a.category))
  ).sort()

  const subcategories = (() => {
    if (selectedCategory === 'all') return []
    const subcats = new Set(
      annotations
        .filter(a => a.category === selectedCategory)
        .map(a => a.subcategory ?? '')
        .filter(s => s !== '')
    )
    return Array.from(subcats).sort()
  })()

  // Calculate counts
  const categoryCounts = (() => {
    const counts = new Map<string, number>()
    annotations.forEach(a => {
      counts.set(a.category, (counts.get(a.category) || 0) + 1)
    })
    return counts
  })()

  const subcategoryCounts = (() => {
    const counts = new Map<string, number>()
    annotations
      .filter(
        a => selectedCategory === 'all' || a.category === selectedCategory
      )
      .forEach(a => {
        if (a.subcategory) {
          counts.set(a.subcategory, (counts.get(a.subcategory) || 0) + 1)
        }
      })
    return counts
  })()

  // Filter annotations based on selection
  const filteredAnnotations = annotations
    .filter(a => {
      if (selectedCategory !== 'all' && a.category !== selectedCategory)
        return false
      if (
        selectedSubcategory !== 'all' &&
        a.subcategory !== selectedSubcategory
      )
        return false
      return true
    })
    .sort((a, b) => a.startFrame - b.startFrame)

  // A point event has no time range to cut, so it cannot become a clip — the
  // same rule the Details panel applies. List them separately instead of
  // letting the backend reject each one and the merge silently omit it.
  const clippableAnnotations = filteredAnnotations.filter(
    a => (a.endFrame ?? a.startFrame) > a.startFrame
  )
  const pointEventCount =
    filteredAnnotations.length - clippableAnnotations.length

  const handleCategoryChange = (category: string) => {
    setSelectedCategory(category)
    // A subcategory belongs to one category; keeping it would filter the new
    // category down to nothing.
    setSelectedSubcategory('all')
  }

  const handleGenerateAndExport = async () => {
    if (!currentProject || clippableAnnotations.length === 0) return

    cancelRequested.current = false
    setIsGenerating(true)
    setProgress(0)

    try {
      // 1. Generate clips for all clippable annotations
      const clipPaths: string[] = []
      let failed = 0
      let completed = 0

      for (const ann of clippableAnnotations) {
        if (cancelRequested.current) {
          toast.info(t('export.video.cancelled', 'Video export cancelled'))
          return
        }

        try {
          // Use store action to generate clip and update local state
          const path = await generateClipForAnnotation(
            currentProject.projectDir,
            currentProject.videoPath,
            ann.id,
            ann.category,
            ann.startFrame,
            ann.endFrame ?? ann.startFrame
          )

          if (path) {
            clipPaths.push(path)
          } else {
            failed++
          }
        } catch (e) {
          failed++
          logger.error(`Failed to generate clip for ${ann.id}`, { error: e })
        }

        completed++
        setProgress((completed / clippableAnnotations.length) * 100)
      }

      if (cancelRequested.current) {
        toast.info(t('export.video.cancelled', 'Video export cancelled'))
        return
      }

      if (clipPaths.length === 0) {
        toast.error(
          t('export.video.noClips', 'No clips generated successfully')
        )
        return
      }

      if (failed > 0) {
        toast.warning(
          t('export.video.partialClips', {
            failed,
            total: clippableAnnotations.length,
            defaultValue:
              '{{failed}} of {{total}} clips could not be generated and are left out',
          })
        )
      }

      // 2. Select export location
      setIsGenerating(false)
      setIsMerging(true)

      const savePath = await save({
        defaultPath: `${currentProject.name}_export.mp4`,
        filters: [
          {
            name: t('export.video.filterVideo', 'Video'),
            extensions: ['mp4'],
          },
        ],
      })

      if (!savePath) {
        setIsMerging(false)
        return // User cancelled
      }

      // 3. Merge clips
      toast.info(t('export.video.toastMerging', 'Merging clips...'))
      const mergeResult = await commands.mergeVideoSegments(clipPaths, savePath)

      if (mergeResult.status === 'ok') {
        toast.success(
          t('export.video.exportCompleted', 'Export completed successfully!')
        )
        onOpenChange(false)
      } else {
        throw new Error(
          mergeResult.error?.message ||
            t('export.video.mergeFailed', 'Merge failed')
        )
      }
    } catch (err) {
      logger.error('Export failed', { error: err })
      toast.error(t('export.failed', 'Export failed'), {
        description: String(err),
      })
    } finally {
      setIsGenerating(false)
      setIsMerging(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={isBusy ? undefined : onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Video className="h-5 w-5" />
            {t('header.videoExport', 'Video Export')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'export.video.description',
              'Filter and export video clips based on your annotations.'
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6 py-4">
          {/* Filters Section */}
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <CountedSelect
                value={selectedCategory}
                onValueChange={handleCategoryChange}
                allLabel={t('export.video.allCategories', 'All Categories')}
                allCount={annotations.length}
                options={categories}
                counts={categoryCounts}
              />
              <CountedSelect
                value={selectedSubcategory}
                onValueChange={setSelectedSubcategory}
                allLabel={t(
                  'export.video.allSubcategories',
                  'All Subcategories'
                )}
                options={subcategories}
                counts={subcategoryCounts}
                disabled={
                  selectedCategory === 'all' || subcategories.length === 0
                }
              />
            </div>
          </div>

          <div className="bg-panel rounded-md p-4 border border-border">
            <div className="flex justify-between items-center mb-2">
              <span className="text-sm font-medium text-foreground">
                {t('export.video.selectedClips', 'Selected Clips')}
              </span>
              <span className="text-xs text-foreground-subtle">
                {clippableAnnotations.length}{' '}
                {t('export.video.segments', 'segments')}
              </span>
            </div>

            {clippableAnnotations.length > 0 ? (
              <div className="max-h-[200px] overflow-y-auto space-y-1 pe-1">
                {clippableAnnotations.map(ann => (
                  <div
                    key={ann.id}
                    className="text-xs text-muted-foreground flex justify-between p-1 bg-panel-raised/50 rounded"
                  >
                    <span>
                      {ann.category}{' '}
                      {ann.subcategory ? `/ ${ann.subcategory}` : ''}
                    </span>
                    <span className="font-mono">
                      {t('export.video.seconds', {
                        value: (
                          presentationTimeOfFrame(
                            frameIndex,
                            ann.endFrame ?? ann.startFrame
                          ) -
                          presentationTimeOfFrame(frameIndex, ann.startFrame)
                        ).toFixed(1),
                        defaultValue: '{{value}} s',
                      })}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-center py-8 text-foreground-subtle text-sm">
                <AlertCircle className="w-8 h-8 mx-auto mb-2 opacity-20" />
                {t('export.video.noAnnotations', 'No annotations match filter')}
              </div>
            )}

            {pointEventCount > 0 && (
              <p className="mt-2 text-xs text-foreground-subtle">
                {t('export.video.pointEventsSkipped', {
                  count: pointEventCount,
                  defaultValue:
                    '{{count}} point events have no time range and are left out',
                })}
              </p>
            )}
          </div>

          {(isGenerating || isMerging) && (
            <div className="space-y-2">
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>
                  {isGenerating
                    ? t('export.video.generating', 'Generating Clips...')
                    : t('export.video.merging', 'Merging Video...')}
                </span>
                <span>{Math.round(progress)}%</span>
              </div>
              <Progress value={progress} className="h-2" />
            </div>
          )}
        </div>

        <DialogFooter>
          {isGenerating ? (
            // Stops after the clip in flight; the merge is a single FFmpeg
            // run and is not interruptible from here.
            <Button
              variant="outline"
              onClick={() => {
                cancelRequested.current = true
              }}
            >
              {t('export.video.stop', 'Stop')}
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isMerging}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
          )}
          <Button
            onClick={handleGenerateAndExport}
            disabled={clippableAnnotations.length === 0 || isBusy}
          >
            {isBusy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {isGenerating
              ? t('export.video.processing', 'Processing...')
              : t('export.video.mergeAndExport', 'Merge & Export')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
