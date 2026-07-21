import type { LucideIcon } from 'lucide-react'

export interface AppCommand {
  id: string
  /** Translation key for the command label (e.g., 'commands.showLeftSidebar.label') */
  labelKey: string
  /** Translation key for the command description (e.g., 'commands.showLeftSidebar.description') */
  descriptionKey?: string
  icon?: LucideIcon
  group?: string
  keywords?: string[]
  execute: (context: CommandContext) => void | Promise<void>
  isAvailable?: (context: CommandContext) => boolean
  shortcut?: string
}

export interface CommandContext {
  // Preferences
  openPreferences: () => void

  // Analysis
  openDataQuality: () => void
  /** True when a project is open and has tracking data loaded. */
  hasTrackingData: () => boolean

  // Notifications
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
}
