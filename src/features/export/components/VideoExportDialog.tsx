import { useState, useMemo } from 'react'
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
import { commands } from '@/lib/bindings'
import { toast } from 'sonner'
import { save } from '@tauri-apps/plugin-dialog'
import { logger } from '@/lib/logger'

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
  const fps = usePlaybackStore(state => state.fps)
  const generateClipForAnnotation = useAnnotationStore(
    state => state.generateClipForAnnotation
  )

  const [selectedCategory, setSelectedCategory] = useState<string>('all')
  const [selectedSubcategory, setSelectedSubcategory] = useState<string>('all')
  const [isGenerating, setIsGenerating] = useState(false)
  const [isMerging, setIsMerging] = useState(false)
  const [progress, setProgress] = useState(0)

  // Get unique categories and subcategories
  const categories = useMemo(() => {
    const cats = new Set(annotations.map(a => a.category))
    return Array.from(cats).sort()
  }, [annotations])

  const subcategories = useMemo(() => {
    if (selectedCategory === 'all') return []
    const subcats = new Set(
      annotations
        .filter(a => a.category === selectedCategory)
        .map(a => a.subcategory ?? '')
        .filter(s => s !== '')
    )
    return Array.from(subcats).sort()
  }, [annotations, selectedCategory])

  // Calculate counts
  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>()
    annotations.forEach(a => {
      counts.set(a.category, (counts.get(a.category) || 0) + 1)
    })
    return counts
  }, [annotations])

  const subcategoryCounts = useMemo(() => {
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
  }, [annotations, selectedCategory])

  // Filter annotations based on selection
  const filteredAnnotations = useMemo(() => {
    return annotations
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
  }, [annotations, selectedCategory, selectedSubcategory])

  // Reset filters when dialog opens
  const handleOpenChange = (newOpen: boolean) => {
    if (newOpen) {
      setSelectedCategory('all')
      setSelectedSubcategory('all')
      setProgress(0)
    }
    onOpenChange(newOpen)
  }

  const handleGenerateAndExport = async () => {
    if (!currentProject || filteredAnnotations.length === 0) return

    setIsGenerating(true)
    setProgress(0)

    try {
      // 1. Generate clips for all filtered annotations
      const clipPaths: string[] = []
      let completed = 0

      for (const ann of filteredAnnotations) {
        // Skip if clip already exists? User might want to regenerate to ensure it's up to date.
        // For simplicity and correctness, we regenerate or ensure it exists.
        // Actually, store has logic. Let's force generation or just ensure path.
        // Since we want to batch this, let's call the store action.

        try {
          // Use store action to generate clip and update local state
          const path = await generateClipForAnnotation(
            currentProject.projectDir,
            currentProject.videoPath,
            ann.id,
            ann.category,
            ann.startFrame,
            ann.endFrame ?? ann.startFrame,
            fps
          )

          if (path) {
            clipPaths.push(path)
            // Store handles DB update and State update
          } else {
            // Error already logged by store
          }
        } catch (e) {
          logger.error(`Failed to generate clip for ${ann.id}`, { error: e })
        }

        completed++
        setProgress((completed / filteredAnnotations.length) * 100)
      }

      if (clipPaths.length === 0) {
        toast.error(t('export.video.noClips', 'No clips generated successfully'))
        return
      }

      // 2. Select export location
      setIsGenerating(false)
      setIsMerging(true)

      const savePath = await save({
        defaultPath: `${currentProject.name}_export.mp4`,
        filters: [{ name: 'Video', extensions: ['mp4'] }],
      })

      if (!savePath) {
        setIsMerging(false)
        return // User cancelled
      }

      // 3. Merge clips
      toast.info(t('export.video.toastMerging', 'Merging clips...'))
      const mergeResult = await commands.mergeVideoSegments(clipPaths, savePath)

      if (mergeResult.status === 'ok') {
        toast.success(t('export.video.exportCompleted', 'Export completed successfully!'))
        onOpenChange(false)
      } else {
        throw new Error(mergeResult.error?.message || t('export.video.mergeFailed', 'Merge failed'))
      }
    } catch (err) {
      logger.error('Export failed', { error: err })
      toast.error(t('export.failed', 'Export failed'), { description: String(err) })
    } finally {
      setIsGenerating(false)
      setIsMerging(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Video className="h-5 w-5" />
            {t('header.videoExport', 'Video Export')}
          </DialogTitle>
          <DialogDescription>
            {t('export.video.description', 'Filter and export video clips based on your annotations.')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6 py-4">
          {/* Filters Section */}
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Select
                  value={selectedCategory}
                  onValueChange={setSelectedCategory}
                >
                  <SelectTrigger className="w-full bg-zinc-900 border-zinc-800 text-zinc-200 focus:ring-indigo-500/20">
                    <SelectValue placeholder={t('export.video.allCategories', 'All Categories')} />
                  </SelectTrigger>
                  <SelectContent className="bg-zinc-900 border-zinc-800">
                    <SelectItem
                      value="all"
                      className="focus:bg-zinc-800 focus:text-zinc-100"
                    >
                      <span className="flex items-center justify-between w-full">
                        <span>{t('export.video.allCategories', 'All Categories')}</span>
                        <span className="text-xs text-zinc-500 ml-2">
                          {annotations.length}
                        </span>
                      </span>
                    </SelectItem>
                    {categories.map(c => (
                      <SelectItem
                        key={c}
                        value={c}
                        className="focus:bg-zinc-800 focus:text-zinc-100"
                      >
                        <span className="flex items-center justify-between w-full min-w-[120px]">
                          <span>{c}</span>
                          <span className="text-xs text-zinc-500 ml-2">
                            {categoryCounts.get(c) || 0}
                          </span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Select
                  value={selectedSubcategory}
                  onValueChange={setSelectedSubcategory}
                  disabled={
                    selectedCategory === 'all' || subcategories.length === 0
                  }
                >
                  <SelectTrigger className="w-full bg-zinc-900 border-zinc-800 text-zinc-200 focus:ring-indigo-500/20 disabled:opacity-50">
                    <SelectValue placeholder={t('export.video.allSubcategories', 'All Subcategories')} />
                  </SelectTrigger>
                  <SelectContent className="bg-zinc-900 border-zinc-800">
                    <SelectItem
                      value="all"
                      className="focus:bg-zinc-800 focus:text-zinc-100"
                    >
                      <span className="flex items-center justify-between w-full">
                        <span>{t('export.video.allSubcategories', 'All Subcategories')}</span>
                      </span>
                    </SelectItem>
                    {subcategories.map(s => (
                      <SelectItem
                        key={s}
                        value={s}
                        className="focus:bg-zinc-800 focus:text-zinc-100"
                      >
                        <span className="flex items-center justify-between w-full min-w-[120px]">
                          <span>{s}</span>
                          <span className="text-xs text-zinc-500 ml-2">
                            {subcategoryCounts.get(s) || 0}
                          </span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>

          <div className="bg-zinc-900 rounded-md p-4 border border-zinc-800">
            <div className="flex justify-between items-center mb-2">
              <span className="text-sm font-medium text-zinc-300">
                {t('export.video.selectedClips', 'Selected Clips')}
              </span>
              <span className="text-xs text-zinc-500">
                {filteredAnnotations.length} {t('export.video.segments', 'segments')}
              </span>
            </div>

            {filteredAnnotations.length > 0 ? (
              <div className="max-h-[200px] overflow-y-auto space-y-1 pr-1">
                {filteredAnnotations.map(ann => (
                  <div
                    key={ann.id}
                    className="text-xs text-zinc-400 flex justify-between p-1 bg-zinc-800/50 rounded"
                  >
                    <span>
                      {ann.category}{' '}
                      {ann.subcategory ? `/ ${ann.subcategory}` : ''}
                    </span>
                    <span className="font-mono">
                      {(
                        ((ann.endFrame ?? ann.startFrame) - ann.startFrame) /
                        fps
                      ).toFixed(1)}
                      s
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-center py-8 text-zinc-500 text-sm">
                <AlertCircle className="w-8 h-8 mx-auto mb-2 opacity-20" />
                {t('export.video.noAnnotations', 'No annotations match filter')}
              </div>
            )}
          </div>

          {(isGenerating || isMerging) && (
            <div className="space-y-2">
              <div className="flex justify-between text-xs text-zinc-400">
                <span>
                  {isGenerating ? t('export.video.generating', 'Generating Clips...') : t('export.video.merging', 'Merging Video...')}
                </span>
                <span>{Math.round(progress)}%</span>
              </div>
              <Progress value={progress} className="h-2" />
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isGenerating || isMerging}
          >
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            onClick={handleGenerateAndExport}
            disabled={
              filteredAnnotations.length === 0 || isGenerating || isMerging
            }
          >
            {isGenerating || isMerging ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : null}
            {isGenerating ? t('export.video.processing', 'Processing...') : t('export.video.mergeAndExport', 'Merge & Export')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
