import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { useProjectStore } from '@/shared/stores/projectStore'
import { logger } from './logger'
import i18n from '@/i18n/config'

/**
 * Open the Telestration window as an independent Tauri window.
 * If already open, focuses the existing window.
 * Passes the current project directory so the child window can load project state.
 */
export async function openTelestrationWindow(): Promise<void> {
  logger.info('[telestration] openTelestrationWindow called')

  const existing = await WebviewWindow.getByLabel('telestration')
  if (existing) {
    logger.info('[telestration] existing window found, focusing')
    await existing.setFocus()
    return
  }

  const project = useProjectStore.getState().currentProject
  const params = new URLSearchParams({ window: 'telestration' })
  if (project?.projectDir) {
    params.set('projectDir', project.projectDir)
  }

  const url = `/?${params.toString()}`
  logger.info('[telestration] spawning new window', {
    projectDir: project?.projectDir ?? '(none)',
    projectName: project?.name ?? '(none)',
  })

  const baseTitle = i18n.t('telestration.title', {
    defaultValue: 'Telestration',
  })
  const title = project ? `${baseTitle} — ${project.name}` : baseTitle

  const telestrationWindow = new WebviewWindow('telestration', {
    url,
    title,
    width: 900,
    height: 600,
    minWidth: 500,
    minHeight: 400,
    resizable: true,
    decorations: true,
    center: true,
    shadow: true,
    // Disable the OS-level drag-drop handler: on macOS WKWebView it intercepts
    // drag events and cancels HTML5 drag-and-drop inside the webview, which
    // silently breaks the ClipsList row reordering. This window has no native
    // file-drop feature, so turning it off is safe.
    dragDropEnabled: false,
  })

  telestrationWindow.once('tauri://created', () => {
    logger.info('[telestration] window created event received')
  })

  telestrationWindow.once('tauri://error', e => {
    logger.error('[telestration] failed to create Telestration window', {
      error: e.payload,
    })
  })
}
