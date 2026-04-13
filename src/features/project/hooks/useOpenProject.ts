import { useState } from 'react'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import { useProjectStore } from '@/shared/stores/projectStore'
import { commands } from '@/lib/bindings'
import type { Project } from '../types'

interface MissingVideoInfo {
  projectDir: string
  projectName: string
  missingVideoPath: string
}

interface UseOpenProjectReturn {
  isOpening: boolean
  missingVideo: MissingVideoInfo | null
  clearMissingVideo: () => void
  openProject: (projectDir: string) => Promise<Project | null>
  selectAndOpenProject: () => Promise<Project | null>
}

export function useOpenProject(): UseOpenProjectReturn {
  const [isOpening, setIsOpening] = useState(false)
  const [missingVideo, setMissingVideo] = useState<MissingVideoInfo | null>(
    null
  )
  const { setCurrentProject, addRecentProject, removeRecentProject } =
    useProjectStore()

  const clearMissingVideo = () => setMissingVideo(null)

  const openProject = async (projectDir: string): Promise<Project | null> => {
    setIsOpening(true)
    try {
      const result = await commands.openProject(projectDir)
      if (result.status === 'error') {
        throw new Error(result.error.message)
      }
      const project = result.data

      // Check if video file exists
      const videoExists = await commands.checkVideoExists(project.videoPath)

      if (!videoExists) {
        // Video file is missing - prompt user to relink
        setMissingVideo({
          projectDir,
          projectName: project.name,
          missingVideoPath: project.videoPath,
        })
        return null
      }

      // Video exists - open project normally
      setCurrentProject(project)
      addRecentProject(projectDir)

      // Initialize Tracking Store
      const {
        initFromProject,
        loadFullTrackingData,
        reset: resetTracking,
      } = (
        await import('@/shared/stores/trackingStore')
      ).useTrackingStore.getState()
      resetTracking()
      initFromProject(project)

      // Load Code Window layout → builds keyboard shortcuts
      const codeWindowStore = (
        await import('@/shared/stores/codeWindowStore')
      ).useCodeWindowStore.getState()
      await codeWindowStore.loadLayout(projectDir)

      // Load annotations for this project
      const { loadAnnotations, clearAnnotations } = (
        await import('@/shared/stores/annotationStore')
      ).useAnnotationStore.getState()
      clearAnnotations()
      await loadAnnotations(projectDir, project.id)

      // Load tracking data
      await loadFullTrackingData()

      toast.success(`Opened "${project.name}"`)
      return project
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to open project'

      // If project is invalid, remove from recent list
      if (message.includes('Not a valid') || message.includes('not found')) {
        removeRecentProject(projectDir)
      }

      toast.error(message)
      return null
    } finally {
      setIsOpening(false)
    }
  }

  const selectAndOpenProject = async (): Promise<Project | null> => {
    const result = await openDialog({
      directory: true,
      multiple: false,
      title: 'Select Project Folder',
    })

    if (!result) {
      return null
    }

    return openProject(result)
  }

  return {
    isOpening,
    missingVideo,
    clearMissingVideo,
    openProject,
    selectAndOpenProject,
  }
}
