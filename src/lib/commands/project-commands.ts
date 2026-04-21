import { FolderPlus, FolderOpen, Home } from 'lucide-react'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { invoke } from '@tauri-apps/api/core'
import { toast } from 'sonner'
import { useProjectStore } from '@/shared/stores/projectStore'
import { emitProjectChanged, emitProjectCleared } from '@/lib/cross-window-sync'
import type { AppCommand } from './types'
import type { Project } from '@/lib/bindings'

export const projectCommands: AppCommand[] = [
  {
    id: 'new-project',
    labelKey: 'commands.newProject.label',
    descriptionKey: 'commands.newProject.description',
    icon: FolderPlus,
    group: 'project',
    shortcut: '⌘+N',
    keywords: ['new', 'project', 'create'],

    execute: () => {
      useProjectStore.getState().setNewProjectDialogOpen(true)
    },
  },

  {
    id: 'open-project',
    labelKey: 'commands.openProject.label',
    descriptionKey: 'commands.openProject.description',
    icon: FolderOpen,
    group: 'project',
    shortcut: '⌘+O',
    keywords: ['open', 'project', 'load'],

    execute: async () => {
      const result = await openDialog({
        directory: true,
        multiple: false,
        title: 'Select Project Folder',
      })

      if (!result) return

      try {
        const project = await invoke<Project>('open_project', {
          projectDir: result,
        })
        useProjectStore.getState().setCurrentProject(project)
        useProjectStore.getState().addRecentProject(result)

        // Reset tracking state before loading new project data
        const {
          reset: resetTracking,
          initFromProject,
          loadFullTrackingData,
        } = (
          await import('@/shared/stores/trackingStore')
        ).useTrackingStore.getState()
        resetTracking()
        initFromProject(project)

        // Load annotations for this project
        const { loadAnnotations, clearAnnotations } = (
          await import('@/shared/stores/annotationStore')
        ).useAnnotationStore.getState()
        clearAnnotations()
        await loadAnnotations(result, project.id)

        // Load tracking data
        await loadFullTrackingData()

        emitProjectChanged({ projectDir: result })
        toast.success(`Opened "${project.name}"`)
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Failed to open project'
        toast.error(message)
      }
    },
  },

  {
    id: 'close-project',
    labelKey: 'commands.closeProject.label',
    descriptionKey: 'commands.closeProject.description',
    icon: Home,
    group: 'project',
    keywords: ['close', 'project', 'home'],

    execute: async () => {
      const { stopLiveCaptureIfActive } = await import('@/store/live-store')
      await stopLiveCaptureIfActive()
      useProjectStore.getState().clearProject()
      const { reset: resetTracking } = (
        await import('@/shared/stores/trackingStore')
      ).useTrackingStore.getState()
      resetTracking()
      emitProjectCleared()
    },

    isAvailable: () => useProjectStore.getState().currentProject !== null,
  },
]
