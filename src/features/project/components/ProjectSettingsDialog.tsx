import { useState, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import { AdaptiveDialogContent } from '@/shared/components/AdaptiveDialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useProjectStore } from '@/shared/stores/projectStore'
import { commands } from '@/lib/bindings'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'

interface ProjectSettingsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function ProjectSettingsDialog({
  open,
  onOpenChange,
}: ProjectSettingsDialogProps) {
  const { t } = useTranslation()
  const currentProject = useProjectStore(state => state.currentProject)
  const setCurrentProject = useProjectStore(state => state.setCurrentProject)
  const [author, setAuthor] = useState('')
  const [description, setDescription] = useState('')
  const [keywords, setKeywords] = useState('')
  const [isSaving, setIsSaving] = useState(false)

  // Initialize form with current project data when opened
  useEffect(() => {
    if (open && currentProject) {
      setAuthor(currentProject.author || '')
      setDescription(currentProject.description || '')
      setKeywords(currentProject.keywords || '')
    }
  }, [open, currentProject])

  const handleSave = async () => {
    if (!currentProject) return

    setIsSaving(true)
    try {
      const result = await commands.updateProjectMetadata(
        currentProject.projectDir,
        author || null,
        description || null,
        keywords || null
      )

      if (result.status === 'ok') {
        setCurrentProject(result.data)
        toast.success(t('projectSettings.saved'))
        onOpenChange(false)
      } else {
        toast.error(
          t('projectSettings.saveFailed', { message: result.error.message })
        )
      }
    } catch (error) {
      console.error('Failed to save project settings:', error)
      toast.error(t('projectSettings.unexpectedError'))
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AdaptiveDialogContent
        preferredWidth={500}
        header={
          <DialogHeader>
            <DialogTitle>{t('projectSettings.title')}</DialogTitle>
            <DialogDescription>
              {t('projectSettings.description')}
            </DialogDescription>
          </DialogHeader>
        }
        footer={
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button onClick={handleSave} disabled={isSaving}>
              {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t('projectSettings.saveChanges')}
            </Button>
          </DialogFooter>
        }
      >
        <div className="grid gap-4 py-4">
          <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,3fr)] items-center gap-2 sm:gap-4">
            <Label htmlFor="project-name" className="text-start sm:text-end">
              {t('projectSettings.name')}
            </Label>
            <Input
              id="project-name"
              value={currentProject?.name || ''}
              disabled
              className="min-w-0"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,3fr)] items-center gap-2 sm:gap-4">
            <Label htmlFor="author" className="text-start sm:text-end">
              {t('projectSettings.author')}
            </Label>
            <Input
              id="author"
              value={author}
              onChange={e => setAuthor(e.target.value)}
              className="min-w-0"
              placeholder={t('projectSettings.authorPlaceholder')}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,3fr)] items-center gap-2 sm:gap-4">
            <Label htmlFor="keywords" className="text-start sm:text-end">
              {t('projectSettings.keywords')}
            </Label>
            <Input
              id="keywords"
              value={keywords}
              onChange={e => setKeywords(e.target.value)}
              className="min-w-0"
              placeholder={t('projectSettings.keywordsPlaceholder')}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,3fr)] items-start gap-2 sm:gap-4">
            <Label
              htmlFor="description"
              className="text-start sm:text-end pt-2"
            >
              {t('projectSettings.descriptionLabel')}
            </Label>
            <Textarea
              id="description"
              value={description}
              onChange={e => setDescription(e.target.value)}
              className="min-w-0"
              placeholder={t('projectSettings.descriptionPlaceholder')}
              rows={4}
            />
          </div>

          <div className="text-xs text-muted-foreground text-center pt-2">
            {t('projectSettings.projectId')} {currentProject?.id}
            <br />
            {t('projectSettings.created')}{' '}
            {currentProject?.createdAt
              ? /^\d+$/.test(currentProject.createdAt)
                ? new Date(
                    parseInt(currentProject.createdAt, 10) * 1000
                  ).toLocaleString()
                : new Date(currentProject.createdAt).toLocaleString()
              : 'N/A'}
          </div>
        </div>
      </AdaptiveDialogContent>
    </Dialog>
  )
}
