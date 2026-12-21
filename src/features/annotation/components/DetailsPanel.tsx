import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { ask } from '@tauri-apps/plugin-dialog'
import { useProjectStore } from '@/shared/stores/projectStore'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { useEffect, useState } from 'react'
import { Trash2, Film, Play, Loader2 } from 'lucide-react'
import { ImportSchemeDialog } from './ImportSchemeDialog'
import { ClipPreviewDialog } from './ClipPreviewDialog'
import { QualifierEditor } from './QualifierEditor'
import { TeamSelect } from './TeamSelect'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'

export function DetailsPanel() {
  const { t } = useTranslation()
  const selectedId = useAnnotationStore(state => state.selectedAnnotationId)
  const annotations = useAnnotationStore(state => state.annotations)
  const updateAnnotation = useAnnotationStore(state => state.updateAnnotation)
  const deleteAnnotation = useAnnotationStore(state => state.deleteAnnotation)
  const generateClipForAnnotation = useAnnotationStore(
    state => state.generateClipForAnnotation
  )
  const currentProject = useProjectStore(state => state.currentProject)

  const annotation = annotations.find(a => a.id === selectedId)

  const [notes, setNotes] = useState(annotation?.notes || '')
  const [isGeneratingClip, setIsGeneratingClip] = useState(false)
  const [clipPreviewOpen, setClipPreviewOpen] = useState(false)

  // Sync internal state when selection changes
  useEffect(() => {
    setNotes(annotation?.notes || '')
  }, [annotation?.id, annotation?.notes])

  const handleNotesChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setNotes(e.target.value)
  }

  const handleNotesBlur = () => {
    if (annotation && currentProject && annotation.notes !== notes) {
      updateAnnotation(currentProject.projectDir, {
        id: annotation.id,
        projectId: currentProject.id,
        notes: notes,
        startFrame: null,
        endFrame: null,
        label: null,
      })
    }
  }

  const handleDelete = async () => {
    if (annotation && currentProject) {
      const confirmed = await ask(t('details.deleteConfirm'), {
        title: t('details.deleteTitle'),
        kind: 'warning',
      })

      if (confirmed) {
        deleteAnnotation(currentProject.projectDir, annotation.id)
      }
    }
  }

  const handleGenerateClip = async () => {
    if (!annotation || !currentProject) return

    const endFrame = annotation.endFrame ?? annotation.startFrame
    if (endFrame <= annotation.startFrame) {
      toast.error(t('details.clipFailed'), {
        description: t('details.clipNeedsRange'),
      })
      return
    }

    setIsGeneratingClip(true)
    try {
      await generateClipForAnnotation(
        currentProject.projectDir,
        currentProject.videoPath,
        annotation.id,
        annotation.category,
        annotation.startFrame,
        endFrame
      )
      toast.success(t('details.clipSuccess'))
    } catch (error) {
      const message =
        error instanceof Error ? error.message : t('details.clipFailed')
      toast.error(t('details.clipFailed'), {
        description: message,
      })
    } finally {
      setIsGeneratingClip(false)
    }
  }

  if (!currentProject) return null

  return (
    <div className="h-full flex flex-col bg-workspace border-t border-border">
      <div className="px-4 py-2 border-b border-border bg-panel/50 flex justify-between items-center shrink-0">
        <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
          {t('details.title')}
        </h3>
        <div className="flex items-center gap-1">
          {annotation &&
            (annotation.clipPath ? (
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6 text-foreground-subtle hover:text-blue-400"
                onClick={() => setClipPreviewOpen(true)}
                title={t('details.previewClip')}
              >
                <Play className="h-3 w-3" />
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6 text-foreground-subtle hover:text-green-400"
                onClick={handleGenerateClip}
                disabled={isGeneratingClip || !annotation.endFrame}
                title={
                  annotation.endFrame
                    ? t('details.generateClip')
                    : t('details.needsEndFrame')
                }
              >
                {isGeneratingClip ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Film className="h-3 w-3" />
                )}
              </Button>
            ))}
          <ImportSchemeDialog />
          {annotation && (
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 text-foreground-subtle hover:text-red-400"
              onClick={handleDelete}
              title={t('details.deleteTooltip')}
            >
              <Trash2 className="h-3 w-3" />
            </Button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto relative">
        {!annotation ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-4 text-sm text-foreground-subtle text-center">
            <p>{t('details.empty')}</p>
            <p className="text-xs mt-2 text-foreground-subtle">
              {t('details.emptyHint')}
            </p>
          </div>
        ) : (
          <div className="p-4 space-y-4">
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <Label className="text-foreground-subtle text-xs">
                  {t('details.label')}
                </Label>
                <div className="font-medium text-foreground select-text cursor-text">
                  {annotation.label}
                </div>
              </div>
              <div>
                <Label className="text-foreground-subtle text-xs">
                  {t('details.subphase')}
                </Label>
                <div className="text-foreground select-text cursor-text">
                  {annotation.subcategory || '-'}
                </div>
              </div>
              <div>
                <Label className="text-foreground-subtle text-xs">
                  {t('details.startFrame')}
                </Label>
                <div className="text-foreground font-mono select-text cursor-text">
                  {annotation.startFrame}
                </div>
              </div>
              <div>
                <Label className="text-foreground-subtle text-xs">
                  {t('details.endFrame')}
                </Label>
                <div className="text-foreground font-mono select-text cursor-text">
                  {annotation.endFrame ?? '-'}
                </div>
              </div>
            </div>

            <TeamSelect annotation={annotation} />

            <QualifierEditor annotation={annotation} />

            <div className="space-y-2">
              <Label className="text-foreground-subtle text-xs">
                {t('details.notes')}
              </Label>
              <Textarea
                value={notes || ''}
                onChange={handleNotesChange}
                onBlur={handleNotesBlur}
                placeholder={t('details.notesPlaceholder')}
                className="bg-panel border-border text-sm resize-none h-24 focus:ring-ring"
              />
            </div>
          </div>
        )}
      </div>

      <ClipPreviewDialog
        open={clipPreviewOpen}
        onOpenChange={setClipPreviewOpen}
        annotation={annotation ?? null}
      />
    </div>
  )
}
