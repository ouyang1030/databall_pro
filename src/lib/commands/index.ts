// Command system exports
export * from './registry'
export * from '../../hooks/use-command-context'
import { settingsCommands } from './settings-commands'
import { windowCommands } from './window-commands'
import { notificationCommands } from './notification-commands'
import { projectCommands } from './project-commands'
import { analysisCommands } from './analysis-commands'
import { layoutCommands } from './layout-commands'
import { registerCommands } from './registry'

/**
 * Initialize the command system by registering all commands.
 * This should be called once during app initialization.
 */
export function initializeCommandSystem(): void {
  registerCommands(settingsCommands)
  registerCommands(windowCommands)
  registerCommands(notificationCommands)
  registerCommands(projectCommands)
  registerCommands(analysisCommands)
  registerCommands(layoutCommands)

  if (import.meta.env.DEV) {
    console.log('Command system initialized')
  }
}

export {
  settingsCommands,
  windowCommands,
  notificationCommands,
  projectCommands,
  analysisCommands,
  layoutCommands,
}
