import i18n from '@/i18n/config'
import { useState } from 'react'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import { useProjectStore } from '@/shared/stores/projectStore'
import { loadProjectFromDir, STALE_ENTRY_PATTERN } from '@/lib/project-actions'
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

/**
 * Welcome-screen variant of "open a project". Wraps the shared
 * `loadProjectFromDir` core with React-state-aware UX:
 *  - `isOpening` for in-flight UI
 *  - `missingVideo` for the relink dialog
 *  - drops stale Recent entries on `gone` / matching error patterns
 *
 * For all non-Welcome entry points (menu, command palette, code that doesn't
 * have access to React state), use `openProjectFromDir` from
 * `@/lib/project-actions` instead — it surfaces missing-video as a toast.
 */
export function useOpenProject(): UseOpenProjectReturn {
  const [isOpening, setIsOpening] = useState(false)
  const [missingVideo, setMissingVideo] = useState<MissingVideoInfo | null>(
    null
  )
  const removeRecentProject = useProjectStore(
    state => state.removeRecentProject
  )

  const clearMissingVideo = () => setMissingVideo(null)

  const openProject = async (projectDir: string): Promise<Project | null> => {
    setIsOpening(true)
    try {
      const result = await loadProjectFromDir(projectDir)
      switch (result.status) {
        case 'opened':
          toast.success(
            i18n.t('toast.project.opened', { name: result.project.name })
          )
          return result.project
        case 'missing-video':
          setMissingVideo({
            projectDir: result.projectDir,
            projectName: result.projectName,
            missingVideoPath: result.missingVideoPath,
          })
          return null
        case 'gone':
          removeRecentProject(result.projectDir)
          toast.error(
            i18n.t('toast.project.folderGone', { dir: result.projectDir })
          )
          return null
        case 'error':
          if (STALE_ENTRY_PATTERN.test(result.message)) {
            removeRecentProject(projectDir)
          }
          toast.error(result.message)
          return null
      }
    } finally {
      setIsOpening(false)
    }
  }

  const selectAndOpenProject = async (): Promise<Project | null> => {
    const result = await openDialog({
      directory: true,
      multiple: false,
      title: i18n.t('dialog.pick.projectFolder'),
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
