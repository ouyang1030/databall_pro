import { useEffect } from 'react'
import type { CommandContext } from '@/lib/commands/types'
import { executeCommand } from '@/lib/commands'

/**
 * Handles global keyboard shortcuts for the application.
 *
 * Handles:
 * - Cmd/Ctrl+, : Open preferences
 * - Cmd/Ctrl+D : Toggle window maximize
 */
export function useKeyboardShortcuts(commandContext: CommandContext) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey) {
        if (e.key === ',') {
          e.preventDefault()
          commandContext.openPreferences()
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
