import { useEffect } from 'react'
import { listen } from '@tauri-apps/api/event'
import { useCommandContext } from './use-command-context'
import { useKeyboardShortcuts } from './use-keyboard-shortcuts'
import { useUIStore } from '@/shared/stores/uiStore'
import { useSetLanguage } from './use-language'
import { logger } from '@/lib/logger'

/**
 * Main window event listeners - handles global keyboard shortcuts and cross-window events.
 *
 * This hook composes specialized hooks for different event types:
 * - useKeyboardShortcuts: Global keyboard shortcuts (Cmd+, Cmd+1, Cmd+2)
 * - Quick pane submit listener: Cross-window communication from quick pane
 * - Language menu listener: applies and persists the native menu's choice
 */
export function useMainWindowEventListeners() {
  const commandContext = useCommandContext()
  const setLanguage = useSetLanguage()

  useKeyboardShortcuts(commandContext)

  // The native Language menu only announces the pick; useSetLanguage applies
  // and persists it — same split the theme menu uses.
  useEffect(() => {
    const handleSetLanguage = (event: Event) =>
      setLanguage((event as CustomEvent<string>).detail)

    window.document.addEventListener('app:set-language', handleSetLanguage)
    return () =>
      window.document.removeEventListener('app:set-language', handleSetLanguage)
  }, [setLanguage])

  // Listen for quick pane submissions (cross-window event)
  useEffect(() => {
    let isMounted = true
    let unlisten: (() => void) | null = null

    listen<{ text: string }>('quick-pane-submit', event => {
      logger.debug('Quick pane submit event received', {
        text: event.payload.text,
      })
      const { setLastQuickPaneEntry } = useUIStore.getState()
      setLastQuickPaneEntry(event.payload.text)
    })
      .then(unlistenFn => {
        if (!isMounted) {
          unlistenFn()
        } else {
          unlisten = unlistenFn
        }
      })
      .catch(error => {
        logger.error('Failed to setup quick-pane-submit listener', { error })
      })

    return () => {
      isMounted = false
      if (unlisten) {
        unlisten()
      }
    }
  }, [])
}
