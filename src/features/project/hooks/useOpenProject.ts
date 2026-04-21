import { useState } from 'react'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { exists } from '@tauri-apps/plugin-fs'
import { toast } from 'sonner'
import { useProjectStore } from '@/shared/stores/projectStore'
import { stopLiveCaptureIfActive } from '@/store/live-store'
import { emitProjectChanged } from '@/lib/cross-window-sync'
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
      // Fast-path for the common "folder got moved/deleted" case when the
      // user clicks a stale entry in Recent Projects. Checking upfront lets
      // us drop the entry and show a specific message without relying on
      // string-matching the Rust error downstream.
      let pathExists = true
      try {
        pathExists = await exists(projectDir)
      } catch {
        // exists() can itself fail on restricted paths; fall through to the
        // normal open path so Rust returns the authoritative error.
      }
      if (!pathExists) {
        removeRecentProject(projectDir)
        toast.error(`Project folder not found: ${projectDir}`)
        return null
      }

      // If a live capture is still running from a previous session, stop it
      // before switching projects. Otherwise the camera stays captured and
      // the VideoPanel would render LiveVideoPlayer pointing at the stale
      // HLS stream while the newly-opened project expects file playback.
      await stopLiveCaptureIfActive()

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

      // Notify auxiliary windows (Code Window) so they can load this project
      emitProjectChanged({ projectDir })

      toast.success(`Opened "${project.name}"`)
      return project
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to open project'

      // If project is invalid / the folder is gone / marker missing / etc.,
      // drop the stale entry so the Recent list stays useful. Case-insensitive
      // match covers variations like "Not a valid", "does not exist",
      // "cannot be resolved" coming from path canonicalization.
      if (
        /not a valid|not found|does not exist|cannot be resolved|no such file/i.test(
          message
        )
      ) {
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
