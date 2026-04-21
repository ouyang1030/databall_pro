import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderOpen, Film, FileJson, Loader2 } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useCreateProject } from '../hooks/useCreateProject'
import { getPlatform } from '@/hooks/use-platform'

export function NewProjectDialog() {
  const { t } = useTranslation()
  const { newProjectDialogOpen, setNewProjectDialogOpen, setNewLiveProjectDialogOpen } = useProjectStore()
  const {
    isCreating,
    selectVideoFile,
    selectLayoutFile,
    selectProjectDir,
    createProject,
  } = useCreateProject()

  const [name, setName] = useState('')
  const [videoPath, setVideoPath] = useState('')
  const [layoutPath, setLayoutPath] = useState('')
  const [baseDir, setBaseDir] = useState('')

  const separator = getPlatform() === 'windows' ? '\\' : '/'
  // Recompute the actual project dir whenever name or baseDir changes
  const projectDir = baseDir && name.trim() ? `${baseDir}${separator}${name.trim()}` : baseDir

  const handleSelectVideo = async () => {
    const path = await selectVideoFile()
    if (path) {
      setVideoPath(path)
      // Auto-fill project name from video filename if empty
      if (!name) {
        const filename =
          path
            .split(/[\\/]/)
            .pop()
            ?.replace(/\.[^.]+$/, '') ?? ''
        setName(filename)
      }
    }
  }

  const handleSelectLayout = async () => {
    const path = await selectLayoutFile()
    if (path) {
      setLayoutPath(path)
    }
  }

  const handleSelectProjectDir = async () => {
    const path = await selectProjectDir()
    if (path) {
      setBaseDir(path)
    }
  }

  const handleCreate = async () => {
    if (!name.trim() || !videoPath || !projectDir) {
      return
    }

    await createProject({
      name: name.trim(),
      videoPath,
      schemePath: layoutPath || null,
      projectDir,
    })

    // Reset form
    setName('')
    setVideoPath('')
    setLayoutPath('')
    setBaseDir('')
  }

  const isValid = name.trim() && videoPath && projectDir

  return (
    <Dialog open={newProjectDialogOpen} onOpenChange={setNewProjectDialogOpen}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>{t('newProject.title')}</DialogTitle>
          <DialogDescription>{t('newProject.description')}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-4">
          {/* Project Name */}
          <div className="grid gap-2">
            <Label htmlFor="name">{t('newProject.projectName')}</Label>
            <Input
              id="name"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder={t('newProject.projectNamePlaceholder')}
              disabled={isCreating}
            />
          </div>

          {/* Video File */}
          <div className="grid gap-2">
            <Label htmlFor="video">{t('newProject.videoFile')}</Label>
            <div className="flex gap-2">
              <Input
                id="video"
                value={videoPath}
                onChange={e => setVideoPath(e.target.value)}
                placeholder={t('newProject.videoFilePlaceholder')}
                className="flex-1"
                disabled={isCreating}
                readOnly
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={handleSelectVideo}
                disabled={isCreating}
              >
                <Film className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {/* Code Window Layout (Optional) */}
          <div className="grid gap-2">
            <Label htmlFor="layout">
              {t('newProject.codeWindowLayout')}{' '}
              <span className="text-muted-foreground">
                ({t('newProject.optional')})
              </span>
            </Label>
            <div className="flex gap-2">
              <Input
                id="layout"
                value={layoutPath}
                onChange={e => setLayoutPath(e.target.value)}
                placeholder={t('newProject.layoutPlaceholder')}
                className="flex-1"
                disabled={isCreating}
                readOnly
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={handleSelectLayout}
                disabled={isCreating}
              >
                <FileJson className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {/* Project Location */}
          <div className="grid gap-2">
            <Label htmlFor="location">{t('newProject.projectLocation')}</Label>
            <div className="flex gap-2">
              <Input
                id="location"
                value={projectDir}
                readOnly
                placeholder={t('newProject.locationPlaceholder')}
                className="flex-1"
                disabled={isCreating}
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={handleSelectProjectDir}
                disabled={isCreating}
              >
                <FolderOpen className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>

        <DialogFooter className="flex flex-row items-center justify-between sm:justify-between w-full">
          <Button
            type="button"
            variant="ghost"
            className="text-red-500 hover:text-red-400 hover:bg-red-500/10 px-2 h-9"
            onClick={() => {
              setNewProjectDialogOpen(false)
              setNewLiveProjectDialogOpen(true)
            }}
            disabled={isCreating}
          >
            <span className="text-sm font-bold">Live</span>
          </Button>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              onClick={() => setNewProjectDialogOpen(false)}
              disabled={isCreating}
            >
              {t('common.cancel')}
            </Button>
            <Button onClick={handleCreate} disabled={!isValid || isCreating}>
              {isCreating ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {t('newProject.creating')}
                </>
              ) : (
                t('newProject.createProject')
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
