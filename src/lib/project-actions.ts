/**
 * Shared project lifecycle actions used by every entry point — native app
 * menu, command palette, Welcome screen, Recent Projects list. The single
 * `loadProjectFromDir` core ensures all entry points run the same side
 * effects (live-capture teardown, store population, cross-window emit) so
 * "works from welcome screen, broken from menu" divergence can't happen.
 */
import i18n from '@/i18n/config'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { exists } from '@tauri-apps/plugin-fs'
import { toast } from 'sonner'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { emitProjectChanged, emitProjectCleared } from '@/lib/cross-window-sync'
import { logger } from '@/lib/logger'
import { commands } from '@/lib/tauri-bindings'
import { stopLiveCaptureIfActive } from '@/shared/stores/liveStore'
import type { Project } from '@/lib/bindings'

/**
 * Outcome of `loadProjectFromDir`. Callers handle each variant explicitly:
 * the Welcome screen surfaces `missing-video` as a relink dialog; the menu /
 * command palette surface it as a toast.
 */
export type LoadProjectResult =
  | { status: 'opened'; project: Project }
  | {
      status: 'missing-video'
      projectDir: string
      projectName: string
      missingVideoPath: string
    }
  | { status: 'gone'; projectDir: string }
  | { status: 'error'; message: string }

/**
 * Call before making `next` the current project. A different video starts at
 * its first frame; nothing else clears the playhead, and until the new video
 * reports a time a tag would be coded at the old project's frame.
 */
export function resetPlayheadFor(next: Pick<Project, 'videoPath'>): void {
  if (useProjectStore.getState().currentProject?.videoPath === next.videoPath)
    return
  usePlaybackStore.setState({
    currentFrame: 0,
    isPlaying: false,
    seekTrigger: null,
  })
}

/**
 * Core "load this project" function. No UI side effects (no toasts, no
 * dialogs). Returns a structured result so each caller can pick its own UX.
 *
 * Side effects on `status: 'opened'`:
 *  - stops any leaking live capture from the previous session
 *  - populates projectStore (current + recent) and trackingStore
 *  - clears + reloads annotationStore
 *  - loads the Code Window layout for the project
 *  - emits `project-changed` so auxiliary windows (Code Window) follow
 */
export async function loadProjectFromDir(
  projectDir: string
): Promise<LoadProjectResult> {
  // Pre-flight: fast-path the "Recent entry points to a moved/deleted folder"
  // case so we can surface a specific message without waiting for Rust to
  // return a generic "Path does not exist" error.
  let pathExists = true
  try {
    pathExists = await exists(projectDir)
  } catch {
    // exists() can fail on restricted paths; fall through to let Rust
    // surface the authoritative error.
  }
  if (!pathExists) {
    return { status: 'gone', projectDir }
  }

  // Stop any live capture that's still running from a previous project,
  // otherwise the camera stays captured and VideoPanel renders the stale
  // HLS stream while the new project expects file playback.
  if (!(await stopLiveCaptureIfActive())) {
    return { status: 'error', message: i18n.t('video.live.stopFailed') }
  }

  try {
    const result = await commands.openProject(projectDir)
    if (result.status === 'error') {
      const message =
        typeof result.error === 'string'
          ? result.error
          : ((result.error as { message?: string }).message ??
            JSON.stringify(result.error))
      return { status: 'error', message }
    }
    const project = result.data

    // Surface missing-video as a structured result so each caller can pick
    // its own UX (relink dialog vs toast).
    const videoExists = await commands.checkVideoExists(project.videoPath)
    if (!videoExists) {
      // `openProject` has already moved the backend's databases to this
      // project, and the one on screen stays there. Left like that, every
      // write for the project on screen is refused and its tracking reads
      // come back empty. Hand the backend back, or close what it can no
      // longer serve.
      const onScreen = useProjectStore.getState().currentProject
      if (onScreen && onScreen.projectDir !== project.projectDir) {
        const restored = await commands.openProject(onScreen.projectDir)
        if (restored.status === 'error') {
          logger.error('Could not return to the open project', {
            error: restored.error,
          })
          await closeCurrentProject()
        }
      }
      return {
        status: 'missing-video',
        projectDir,
        projectName: project.name,
        missingVideoPath: project.videoPath,
      }
    }

    resetPlayheadFor(project)
    useProjectStore.getState().setCurrentProject(project)
    useProjectStore.getState().addRecentProject(projectDir)

    const {
      reset: resetTracking,
      initFromProject,
      loadTrackingData,
    } = useTrackingStore.getState()
    resetTracking()
    initFromProject(project)

    // Load Code Window layout → populates keyboard shortcuts.
    try {
      await useCodeWindowStore.getState().loadLayout(projectDir)
    } catch (error) {
      logger.warn('Project opened without its code window layout', { error })
      toast.warning(i18n.t('toast.project.layoutLoadFailed'))
    }

    const { loadAnnotations, clearAnnotations } = useAnnotationStore.getState()
    clearAnnotations()
    await loadAnnotations(projectDir, project.id)

    await loadTrackingData()

    emitProjectChanged({ projectDir })
    return { status: 'opened', project }
  } catch (error) {
    return {
      status: 'error',
      message:
        error instanceof Error
          ? error.message
          : i18n.t('toast.project.openFailed'),
    }
  }
}

/** Pattern shared by all error-message classifications: a stale Recent
 * entry should be dropped on these specific failure modes. */
const STALE_ENTRY_PATTERN =
  /not a valid|not found|does not exist|cannot be resolved|no such file/i

/**
 * Open a project from a known directory, with toast-based UX.
 *
 * Used by every non-Welcome entry point (native menu, command palette).
 * The Welcome screen uses `useOpenProject` instead so it can surface the
 * relink dialog for missing videos.
 */
export async function openProjectFromDir(projectDir: string): Promise<void> {
  const result = await loadProjectFromDir(projectDir)

  switch (result.status) {
    case 'opened':
      toast.success(
        i18n.t('toast.project.opened', { name: result.project.name })
      )
      return
    case 'missing-video':
      toast.error(
        i18n.t('toast.project.videoMissing', { name: result.projectName })
      )
      return
    case 'gone':
      useProjectStore.getState().removeRecentProject(result.projectDir)
      toast.error(
        i18n.t('toast.project.folderGone', { dir: result.projectDir })
      )
      return
    case 'error':
      logger.error('openProjectFromDir failed', { error: result.message })
      if (STALE_ENTRY_PATTERN.test(result.message)) {
        useProjectStore.getState().removeRecentProject(projectDir)
      }
      toast.error(result.message)
      return
  }
}

/** Show the native folder picker, then load the chosen project. No-op on cancel. */
export async function pickAndOpenProject(): Promise<void> {
  const result = await openDialog({
    directory: true,
    multiple: false,
    title: i18n.t('dialog.pick.projectFolder'),
  })
  if (!result) return
  await openProjectFromDir(result)
}

/**
 * Close the current project: stop any live capture, clear stores, broadcast
 * the cleared state to other windows.
 */
export async function closeCurrentProject(): Promise<void> {
  if (!(await stopLiveCaptureIfActive())) return
  useProjectStore.getState().clearProject()
  useTrackingStore.getState().reset()
  emitProjectCleared()
}

export { STALE_ENTRY_PATTERN }
