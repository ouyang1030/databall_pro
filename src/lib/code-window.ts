import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useUIStore } from '@/store/ui-store'
import { logger } from './logger'

/**
 * Open the Code Window as an independent Tauri window.
 * If already open, focuses the existing window.
 * If currently embedded in the Pitch panel, detaches first so the user gets a
 * single standalone window instead of a duplicate.
 * Passes the current project directory so the child window can load project state.
 */
export async function openCodeWindow(): Promise<void> {
  // If the code window is currently embedded, detach it rather than spawning a duplicate.
  if (useUIStore.getState().codeWindowEmbedded) {
    useUIStore.getState().setCodeWindowEmbedded(false)
  }

  const existing = await WebviewWindow.getByLabel('code-window')
  if (existing) {
    await existing.setFocus()
    return
  }

  const project = useProjectStore.getState().currentProject
  const params = new URLSearchParams({ window: 'codewindow' })
  if (project?.projectDir) {
    params.set('projectDir', project.projectDir)
  }

  const codeWindow = new WebviewWindow('code-window', {
    url: `/?${params.toString()}`,
    title: project ? `Code Window — ${project.name}` : 'Code Window',
    width: 700,
    height: 550,
    minWidth: 400,
    minHeight: 300,
    resizable: true,
    decorations: true,
    center: true,
    shadow: true,
  })

  codeWindow.once('tauri://error', (e) => {
    logger.error('Failed to create Code Window', { error: e.payload })
  })
}
