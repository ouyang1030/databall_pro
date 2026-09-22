import { useEffect } from 'react'
import { useCommandContext } from './use-command-context'
import { useKeyboardShortcuts } from './use-keyboard-shortcuts'
import { useSetLanguage } from './use-language'

/**
 * Main window event listeners - handles global keyboard shortcuts and cross-window events.
 *
 * This hook composes specialized hooks for different event types:
 * - useKeyboardShortcuts: Global keyboard shortcuts (Cmd+, Cmd+1, Cmd+2)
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
}
