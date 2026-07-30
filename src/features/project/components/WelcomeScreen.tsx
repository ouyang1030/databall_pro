import { FolderPlus, FolderOpen } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { useProjectStore } from '@/shared/stores/projectStore'
import { RecentProjectsList } from './RecentProjectsList'
import { RelinkVideoDialog } from './RelinkVideoDialog'
import { useOpenProject } from '../hooks/useOpenProject'

export function WelcomeScreen() {
  const { t } = useTranslation()
  const setNewProjectDialogOpen = useProjectStore(
    state => state.setNewProjectDialogOpen
  )
  const { selectAndOpenProject, missingVideo, clearMissingVideo } =
    useOpenProject()

  return (
    <div className="relative flex h-full w-full items-center justify-center bg-workspace">
      <div className="w-full max-w-lg px-6">
        {/* Header */}
        <div className="text-center mb-8">
          <h1 className="text-3xl font-bold tracking-tight text-foreground">
            {t('welcome.title')}
          </h1>
          <p className="text-sm text-foreground-subtle mt-1">
            {t('welcome.subtitle')}
          </p>
        </div>

        {/* Action Buttons */}
        <div className="flex gap-3 mb-8">
          <Button
            onClick={() => setNewProjectDialogOpen(true)}
            className="flex-1"
            size="lg"
          >
            <FolderPlus className="mr-2 h-4 w-4" />
            {t('welcome.newProject')}
          </Button>
          <Button
            onClick={selectAndOpenProject}
            variant="outline"
            className="flex-1"
            size="lg"
          >
            <FolderOpen className="mr-2 h-4 w-4" />
            {t('welcome.openProject')}
          </Button>
        </div>

        {/* Recent Projects */}
        <div>
          <h2 className="text-sm font-medium text-muted-foreground mb-3">
            {t('welcome.recentProjects')}
          </h2>
          <div className="bg-panel/50 rounded-lg border border-border p-2">
            <RecentProjectsList />
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="absolute bottom-2 text-center text-xs text-foreground-subtle">
        &copy; 2026 Sports Data Analytics Lab &middot; University of Vienna
      </div>

      {/* Relink Video Dialog */}
      {missingVideo && (
        <RelinkVideoDialog
          open={!!missingVideo}
          onOpenChange={open => !open && clearMissingVideo()}
          projectDir={missingVideo.projectDir}
          missingVideoPath={missingVideo.missingVideoPath}
          projectName={missingVideo.projectName}
        />
      )}
    </div>
  )
}
