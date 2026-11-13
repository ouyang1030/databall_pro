import { useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { AlertTriangle, FolderOpen } from 'lucide-react'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useProjectStore } from '@/shared/stores/projectStore'
import { commands } from '@/lib/tauri-bindings'
import { loadProjectFromDir } from '@/lib/project-actions'
import { VIDEO_EXTENSIONS } from '@/lib/video-extensions'

interface RelinkVideoDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectDir: string
  missingVideoPath: string
  projectName: string
}

export function RelinkVideoDialog({
  open,
  onOpenChange,
  projectDir,
  missingVideoPath,
  projectName,
}: RelinkVideoDialogProps) {
  const { t } = useTranslation()
  const [isRelinking, setIsRelinking] = useState(false)
  const removeRecentProject = useProjectStore(
    state => state.removeRecentProject
  )

  const handleRelink = async () => {
    const result = await openDialog({
      multiple: false,
      title: t('dialog.pick.videoFile'),
      filters: [
        {
          name: t('dialog.pick.videoFilesFilter'),
          extensions: VIDEO_EXTENSIONS,
        },
      ],
    })

    if (!result) return

    setIsRelinking(true)
    try {
      const ipcResult = await commands.updateProjectVideoPath(
        projectDir,
        result
      )
      if (ipcResult.status !== 'ok') {
        throw new Error(ipcResult.error.message)
      }
      // Through the same path as any other open: setting the project alone
      // showed it without its annotations, code window layout or tracking.
      const opened = await loadProjectFromDir(projectDir)
      if (opened.status !== 'opened') {
        throw new Error(
          opened.status === 'error'
            ? opened.message
            : t('toast.project.relinkFailed')
        )
      }
      toast.success(t('toast.project.videoRelinked', { name: projectName }))
      onOpenChange(false)
    } catch (error) {
      const message =
        error instanceof Error ? error.message : t('toast.project.relinkFailed')
      toast.error(message)
    } finally {
      setIsRelinking(false)
    }
  }

  const handleCancel = () => {
    // Remove from recent projects since we couldn't open it
    removeRecentProject(projectDir)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-yellow-500" />
            {t('relink.title')}
          </DialogTitle>
          <DialogDescription className="space-y-2">
            <p>
              <Trans
                i18nKey="relink.body"
                values={{ name: projectName }}
                components={{ strong: <strong /> }}
              />
            </p>
            <p className="rounded bg-panel-raised px-2 py-1 font-mono text-xs text-muted-foreground break-all">
              {missingVideoPath}
            </p>
            <p>{t('relink.hint')}</p>
          </DialogDescription>
        </DialogHeader>

        <DialogFooter className="flex-col gap-2 sm:flex-row">
          <Button
            variant="outline"
            onClick={handleCancel}
            disabled={isRelinking}
          >
            {t('common.cancel')}
          </Button>
          <Button onClick={handleRelink} disabled={isRelinking}>
            <FolderOpen className="mr-2 h-4 w-4" />
            {isRelinking ? t('relink.relinking') : t('relink.locate')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
