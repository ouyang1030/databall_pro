import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { logger } from './logger'
import i18n from '@/i18n/config'

/**
 * Open the Code Window as an independent Tauri window.
 * If already open, focuses the existing window.
 * If currently embedded in the Pitch panel, detaches first so the user gets a
 * single standalone window instead of a duplicate.
 * Passes the current project directory so the child window can load project state.
 */
export async function openCodeWindow(): Promise<void> {
  const wasEmbedded = useUIStore.getState().codeWindowEmbedded
  logger.info('[code-window] openCodeWindow called', {
    wasEmbedded,
    userAgent: navigator.userAgent,
  })

  // If the code window is currently embedded, detach it rather than spawning a duplicate.
  if (wasEmbedded) {
    useUIStore.getState().setCodeWindowEmbedded(false)
  }

  const existing = await WebviewWindow.getByLabel('code-window')
  if (existing) {
    logger.info('[code-window] existing window found, focusing')
    await existing.setFocus()
    return
  }

  const project = useProjectStore.getState().currentProject
  const params = new URLSearchParams({ window: 'codewindow' })
  if (project?.projectDir) {
    params.set('projectDir', project.projectDir)
  }

  const url = `/?${params.toString()}`
  logger.info('[code-window] spawning new window', {
    projectDir: project?.projectDir ?? '(none)',
    projectName: project?.name ?? '(none)',
    rawProjectDir: project?.projectDir,
    encodedUrl: url,
    decodedProjectDirInUrl: params.get('projectDir'),
  })

  const baseTitle = i18n.t('codeWindow.title', { defaultValue: 'Code Window' })
  const title = project ? `${baseTitle} — ${project.name}` : baseTitle

  const codeWindow = new WebviewWindow('code-window', {
    url,
    title,
    width: 700,
    height: 550,
    minWidth: 400,
    minHeight: 300,
    resizable: true,
    decorations: true,
    center: true,
    shadow: true,
  })

  codeWindow.once('tauri://created', () => {
    logger.info('[code-window] window created event received')
  })

  codeWindow.once('tauri://error', e => {
    logger.error('[code-window] failed to create Code Window', {
      error: e.payload,
    })
  })
}
