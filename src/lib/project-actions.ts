/**
 * Shared project lifecycle actions used by both the native app menu and the
 * command palette. Keeps "load this project dir" semantics in one place so a
 * change to side effects (tracking reset, annotation loading, cross-window
 * notifications) can't drift between the two entry points.
 */
import { invoke } from '@tauri-apps/api/core'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { emitProjectChanged, emitProjectCleared } from '@/lib/cross-window-sync'
import { logger } from '@/lib/logger'
import type { Project } from '@/lib/bindings'

/**
 * Load a project from a known directory path: invoke the Rust command,
 * publish the project to stores, reset tracking, load annotations, broadcast
 * to other windows. Surfaces errors via toast.
 */
export async function openProjectFromDir(projectDir: string): Promise<void> {
  try {
    const project = await invoke<Project>('open_project', { projectDir })
    useProjectStore.getState().setCurrentProject(project)
    useProjectStore.getState().addRecentProject(projectDir)

    const {
      reset: resetTracking,
      initFromProject,
      loadFullTrackingData,
    } = useTrackingStore.getState()
    resetTracking()
    initFromProject(project)

    const { loadAnnotations, clearAnnotations } = useAnnotationStore.getState()
    clearAnnotations()
    await loadAnnotations(projectDir, project.id)
    await loadFullTrackingData()

    emitProjectChanged({ projectDir })
    toast.success(`Opened "${project.name}"`)
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Failed to open project'
    logger.error('openProjectFromDir failed', { error })
    toast.error(message)
  }
}

/** Show the native folder picker, then load the chosen project. No-op on cancel. */
export async function pickAndOpenProject(): Promise<void> {
  const result = await openDialog({
    directory: true,
    multiple: false,
    title: 'Select Project Folder',
  })
  if (!result) return
  await openProjectFromDir(result)
}

/**
 * Close the current project: stop any live capture, clear stores, broadcast
 * the cleared state to other windows.
 */
export async function closeCurrentProject(): Promise<void> {
  const { stopLiveCaptureIfActive } = await import('@/store/live-store')
  await stopLiveCaptureIfActive()
  useProjectStore.getState().clearProject()
  useTrackingStore.getState().reset()
  emitProjectCleared()
}
