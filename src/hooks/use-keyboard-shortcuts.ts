import { useEffect } from 'react'
import type { CommandContext } from '@/lib/commands/types'
import { executeCommand } from '@/lib/commands'
import { useUIStore } from '@/shared/stores/uiStore'
import { logger } from '@/lib/logger'

/**
 * Handles global keyboard shortcuts for the application.
 *
 * Handles:
 * - Cmd/Ctrl+, : Open preferences
 * - Cmd/Ctrl+1 : Collapse/expand the Pitch panel
 * - Cmd/Ctrl+2 : Collapse/expand the Details panel
 * - Cmd/Ctrl+D : Toggle window maximize
 */
export function useKeyboardShortcuts(commandContext: CommandContext) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey) {
        if (e.key === ',') {
          e.preventDefault()
          // On macOS the native menu's CmdOrCtrl+, accelerator usually eats
          // this keystroke before the webview sees it, so a silent no-op can
          // mean either path died. Log which one actually ran.
          logger.debug('Preferences shortcut handled by the DOM listener')
          commandContext.openPreferences()
          return
        }
        if (e.key === '1') {
          e.preventDefault()
          useUIStore.getState().togglePitchPanel()
          return
        }
        if (e.key === '2') {
          e.preventDefault()
          useUIStore.getState().toggleDetailsPanel()
          return
        }
        if (e.key === 'd' || e.key === 'D') {
          e.preventDefault()
          executeCommand('window-toggle-maximize', commandContext)
          return
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [commandContext])
}
