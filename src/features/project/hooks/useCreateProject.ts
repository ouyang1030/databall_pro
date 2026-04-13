import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import { useProjectStore } from '@/shared/stores/projectStore'
import type { Project, CreateProjectInput } from '../types'

interface UseCreateProjectReturn {
  isCreating: boolean
  selectVideoFile: () => Promise<string | null>
  selectLayoutFile: () => Promise<string | null>
  selectProjectDir: () => Promise<string | null>
  createProject: (input: CreateProjectInput) => Promise<Project | null>
}

export function useCreateProject(): UseCreateProjectReturn {
  const [isCreating, setIsCreating] = useState(false)
  const { setCurrentProject, addRecentProject, setNewProjectDialogOpen } =
    useProjectStore()

  const selectVideoFile = async (): Promise<string | null> => {
    const result = await openDialog({
      multiple: false,
      filters: [
        {
          name: 'Video',
          extensions: ['mp4', 'mkv', 'mov', 'avi', 'm4v'],
        },
      ],
    })
    return result ?? null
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
    return result ?? null
  }

  const selectProjectDir = async (): Promise<string | null> => {
    const result = await openDialog({
      directory: true,
      multiple: false,
    })
    return result ?? null
  }

  const createProject = async (
    input: CreateProjectInput
  ): Promise<Project | null> => {
    setIsCreating(true)
    try {
      const project = await invoke<Project>('create_project', { input })
      setCurrentProject(project)
      addRecentProject(input.projectDir)
      setNewProjectDialogOpen(false)

      // Initialize project stores
      const { initFromProject } = (
        await import('@/shared/stores/trackingStore')
      ).useTrackingStore.getState()
      initFromProject(project)

      // If a layout file was provided, detect its format and load accordingly
      if (input.schemePath) {
        try {
          const { readTextFile } = await import('@tauri-apps/plugin-fs')
          const content = await readTextFile(input.schemePath)
          const parsed = JSON.parse(content)

          if (Array.isArray(parsed.buttons)) {
            // code-window.json format — save as the project's layout
            const { useCodeWindowStore } = await import('@/shared/stores/codeWindowStore')
            const store = useCodeWindowStore.getState()
            store.setLayout(parsed)
            await store.saveLayout(project.projectDir)
          }
        } catch {
          // Non-fatal — app works fine without a pre-loaded layout
        }
      }

      // Load code window layout (picks up what we just saved, or existing)
      const { useCodeWindowStore } = await import('@/shared/stores/codeWindowStore')
      await useCodeWindowStore.getState().loadLayout(project.projectDir)

      const { loadAnnotations, clearAnnotations } = (
        await import('@/shared/stores/annotationStore')
      ).useAnnotationStore.getState()
      clearAnnotations()
      await loadAnnotations(project.projectDir, project.id)

      toast.success(`Project "${project.name}" created`)
      return project
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to create project'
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
