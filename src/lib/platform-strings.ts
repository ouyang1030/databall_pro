import type { AppPlatform } from '@/hooks/use-platform'

/**
 * Platform-specific UI strings.
 * Maps platform-agnostic actions to platform-specific labels.
 */
export interface PlatformStrings {
  /** Label for revealing a file in the file manager */
  revealInFileManager: string
  /** Name of the platform's file manager */
  fileManagerName: string
  /** Modifier key name (Cmd on macOS, Ctrl elsewhere) */
  modifierKey: string
  /** Modifier key symbol for keyboard shortcuts */
  modifierKeySymbol: string
  /** Option/Alt key name */
  optionKey: string
  /** Option/Alt key symbol */
  optionKeySymbol: string
  /** Preferences/Settings label */
  preferencesLabel: string
  /** Quit/Exit application label */
  quitLabel: string
  /** Trash/Recycle Bin name */
  trashName: string
}

const macOSStrings: PlatformStrings = {
  revealInFileManager: 'Reveal in Finder',
  fileManagerName: 'Finder',
  modifierKey: 'Cmd',
  modifierKeySymbol: '⌘',
  optionKey: 'Option',
  optionKeySymbol: '⌥',
  preferencesLabel: 'Preferences',
  quitLabel: 'Quit',
  trashName: 'Trash',
}

const windowsStrings: PlatformStrings = {
  revealInFileManager: 'Show in Explorer',
  fileManagerName: 'Explorer',
  modifierKey: 'Ctrl',
  modifierKeySymbol: 'Ctrl',
  optionKey: 'Alt',
  optionKeySymbol: 'Alt',
  preferencesLabel: 'Settings',
  quitLabel: 'Exit',
  trashName: 'Recycle Bin',
}

const linuxStrings: PlatformStrings = {
  revealInFileManager: 'Show in Files',
  fileManagerName: 'Files',
  modifierKey: 'Ctrl',
  modifierKeySymbol: 'Ctrl',
  optionKey: 'Alt',
  optionKeySymbol: 'Alt',
  preferencesLabel: 'Preferences',
  quitLabel: 'Quit',
  trashName: 'Trash',
}

/**
 * Get platform-specific strings for UI labels.
 *
 * @param platform - The current platform, or undefined for defaults (macOS)
 * @returns Platform-specific string mappings
 *
 * @example
 * const platform = usePlatform()
 * const strings = getPlatformStrings(platform)
 * // strings.revealInFileManager === 'Reveal in Finder' on macOS
 */
export function getPlatformStrings(
  platform: AppPlatform | undefined
): PlatformStrings {
  switch (platform) {
    case 'windows':
      return windowsStrings
    case 'linux':
      return linuxStrings
    case 'macos':
    default:
      // Default to macOS strings while platform is being detected
      return macOSStrings
  }
}
