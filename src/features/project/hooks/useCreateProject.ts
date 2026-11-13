import i18n from '@/i18n/config'
import { useState } from 'react'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import { useProjectStore } from '@/shared/stores/projectStore'
import { emitProjectChanged } from '@/lib/cross-window-sync'
import { commands } from '@/lib/bindings'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { stopLiveCaptureIfActive } from '@/shared/stores/liveStore'
import { readTextFile } from '@tauri-apps/plugin-fs'
import type { Project, CreateProjectInput } from '../types'
import { logger } from '@/lib/logger'
import { resetPlayheadFor } from '@/lib/project-actions'
import { VIDEO_EXTENSIONS } from '@/lib/video-extensions'

interface CreateProjectOptions {
  /** The new project records the capture already running (a live project). */
  keepLiveCapture?: boolean
}

interface UseCreateProjectReturn {
  isCreating: boolean
  selectVideoFile: () => Promise<string | null>
  selectLayoutFile: () => Promise<string | null>
  selectProjectDir: () => Promise<string | null>
  createProject: (
    input: CreateProjectInput,
    options?: CreateProjectOptions
  ) => Promise<Project | null>
}

export function useCreateProject(): UseCreateProjectReturn {
  const [isCreating, setIsCreating] = useState(false)

  const selectVideoFile = async (): Promise<string | null> => {
    const result = await openDialog({
      multiple: false,
      filters: [
        {
          name: 'Video',
          extensions: VIDEO_EXTENSIONS,
        },
      ],
    })
    return result
  }

  const selectLayoutFile = async (): Promise<string | null> => {
    const result = await openDialog({
      multiple: false,
      filters: [
        {
          name: 'Code Window Layout',
          extensions: ['json'],
        },
      ],
    })
    return result
  }

  const selectProjectDir = async (): Promise<string | null> => {
    const result = await openDialog({
      directory: true,
      multiple: false,
    })
    return result
  }

  const createProject = async (
    input: CreateProjectInput,
    options: CreateProjectOptions = {}
  ): Promise<Project | null> => {
    setIsCreating(true)
    try {
      // Using the typed binding (rather than raw invoke) so the AppError from
      // Rust comes back as a structured { type, message } Result instead of
      // being rejected as an opaque object that surfaced as "Failed to create
      // project" and hid the actual cause from the user.
      const result = await commands.createProject(input)
      if (result.status === 'error') {
        toast.error(result.error.message)
        return null
      }
      const project = result.data
      // A capture left running from the previous project would keep the
      // camera and keep VideoPanel on its stream, as opening a project
      // prevents. Only after creation succeeded: a failure keeps the session
      // on screen, recording included. Stopping writes nothing to a project
      // database, so the backend already being on the new one is fine.
      if (!options.keepLiveCapture) await stopLiveCaptureIfActive()
      // Read actions off the store rather than subscribing to it: this hook is
      // held by NewProjectDialog and NewLiveProjectDialog, both of which
      // MainWindow keeps mounted, so a subscription would re-render two closed
      // dialogs on every unrelated projectStore write.
      const { setCurrentProject, addRecentProject, setNewProjectDialogOpen } =
        useProjectStore.getState()
      resetPlayheadFor(project)
      setCurrentProject(project)
      addRecentProject(input.projectDir)
      setNewProjectDialogOpen(false)

      // Initialize project stores
      // Reset first, as opening does: the previous project's tracking would
      // otherwise stay on the pitch over the new project's empty database.
      const { reset: resetTracking, initFromProject } =
        useTrackingStore.getState()
      resetTracking()
      initFromProject(project)

      // If a layout file was provided, detect its format and load accordingly
      if (input.schemePath) {
        try {
          const content = await readTextFile(input.schemePath)
          const parsed = JSON.parse(content)

          if (Array.isArray(parsed.buttons)) {
            // code-window.json format — save as the project's layout
            const store = useCodeWindowStore.getState()
            store.setLayout(parsed)
            await store.saveLayout(project.projectDir)
          }
        } catch (error) {
          logger.warn('Failed to import the selected code window layout', {
            error,
          })
          toast.warning(i18n.t('toast.project.layoutImportFailed'))
        }
      }

      // Load code window layout (picks up what we just saved, or existing)
      try {
        await useCodeWindowStore.getState().loadLayout(project.projectDir)
      } catch (error) {
        logger.warn('Failed to load the project code window layout', { error })
        toast.warning(i18n.t('toast.project.createdLayoutLoadFailed'))
      }

      const { loadAnnotations, clearAnnotations } =
        useAnnotationStore.getState()
      clearAnnotations()
      await loadAnnotations(project.projectDir, project.id)

      // Notify auxiliary windows (Code Window) so they can load this project
      emitProjectChanged({ projectDir: project.projectDir })

      toast.success(i18n.t('toast.project.created', { name: project.name }))
      return project
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : i18n.t('toast.project.createFailed')
      toast.error(message)
      return null
    } finally {
      setIsCreating(false)
    }
  }

  return {
    isCreating,
    selectVideoFile,
    selectLayoutFile,
    selectProjectDir,
    createProject,
  }
}
