import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { useQualifierMatrixStore } from '@/features/timeline/stores/qualifierMatrixStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { logger } from './logger'
import i18n from '@/i18n/config'

const MATRIX_WINDOW_LABEL = 'qualifier-matrix'

let generation = 0

/** Marks the Matrix window open until `win` is destroyed. */
function track(win: WebviewWindow): void {
  const current = ++generation
  useQualifierMatrixStore.getState().setWindowOpen(true)
  void win.once('tauri://destroyed', () => {
    if (current === generation)
      useQualifierMatrixStore.getState().setWindowOpen(false)
  })
}

/**
 * Finds an open Matrix window — one opened before the main window reloaded —
 * and follows it until it closes. Resolves whether there is one.
 */
export async function watchMatrixWindow(): Promise<boolean> {
  const existing = await WebviewWindow.getByLabel(MATRIX_WINDOW_LABEL)
  if (!existing) return false
  track(existing)
  return true
}

/** Opens the qualifier Matrix window, or focuses it when it is open. */
export async function openMatrixWindow(): Promise<void> {
  const existing = await WebviewWindow.getByLabel(MATRIX_WINDOW_LABEL)
  if (existing) {
    if (!useQualifierMatrixStore.getState().windowOpen) track(existing)
    await existing.setFocus()
    return
  }
  const project = useProjectStore.getState().currentProject
  const baseTitle = i18n.t('matrix.title')
  const matrixWindow = new WebviewWindow(MATRIX_WINDOW_LABEL, {
    url: '/?window=matrix',
    title: project ? `${baseTitle} — ${project.name}` : baseTitle,
    width: 900,
    height: 520,
    minWidth: 420,
    minHeight: 260,
    resizable: true,
    decorations: true,
    center: true,
    shadow: true,
  })
  track(matrixWindow)
  void matrixWindow.once('tauri://error', event => {
    useQualifierMatrixStore.getState().setWindowOpen(false)
    logger.error('[matrix-window] failed to create the Matrix window', {
      error: event.payload,
    })
  })
}
