export interface CloseRequestEventLike {
  preventDefault: () => void
}

export interface CloseFlushWindowLike {
  onCloseRequested: (
    handler: (event: CloseRequestEventLike) => void | Promise<void>
  ) => Promise<() => void>
  destroy: () => Promise<void>
}

type CloseTask = () => Promise<void>
const closeTasks = new Set<CloseTask>()

/** Register work (for example export cancellation) that must settle before a
 * Telestration window can be destroyed. */
export function registerCloseTask(task: CloseTask): () => void {
  closeTasks.add(task)
  return () => closeTasks.delete(task)
}

async function runCloseTasks(): Promise<void> {
  await Promise.all([...closeTasks].map(task => task()))
}

/**
 * Hold the native close request until the latest frontend persistence writes
 * have settled, then destroy the webview directly. Re-entering `close()` here
 * would emit another close request and rely on Tauri's implicit destroy path.
 */
export function installCloseFlushGuard(
  window: CloseFlushWindowLike,
  flush: () => Promise<void>,
  onError: (error: unknown) => void = () => undefined
): Promise<() => void> {
  let closeInProgress = false

  return window.onCloseRequested(async event => {
    event.preventDefault()
    if (closeInProgress) return
    closeInProgress = true

    try {
      await flush()
      if (closeTasks.size > 0) {
        await runCloseTasks()
        // A final edit can arrive while a long export is cancelling.
        await flush()
      }
      await window.destroy()
    } catch (error) {
      closeInProgress = false
      onError(error)
    }
  })
}
