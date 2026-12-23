/**
 * Application menu builder using Tauri's JavaScript API.
 *
 * This module creates native menus from JavaScript, enabling i18n support
 * through react-i18next. Menus are rebuilt when the language changes.
 */
import {
  Menu,
  MenuItem,
  Submenu,
  PredefinedMenuItem,
} from '@tauri-apps/api/menu'
import { getCurrentWindow } from '@tauri-apps/api/window'
import i18n from '@/i18n/config'
import { useUIStore } from '@/shared/stores/uiStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { logger } from '@/lib/logger'
import { getPlatform } from '@/hooks/use-platform'
import { openCodeWindow } from '@/lib/code-window'
import { openTelestrationWindow } from '@/lib/telestration'
import { openMatrixWindow } from '@/lib/matrix-window'
import { HELP_URLS, helpCenterUrl, openHelpUrl } from '@/lib/help-urls'
import { pickAndOpenProject, closeCurrentProject } from '@/lib/project-actions'

const APP_NAME = 'DataballPro'

/**
 * Build and set the application menu with translated labels.
 */
export async function buildAppMenu(): Promise<Menu> {
  const t = i18n.t.bind(i18n)
  const isMac = getPlatform() === 'macos'

  try {
    const themeSubmenu = await Submenu.new({
      text: t('menu.theme', { defaultValue: 'Theme' }),
      items: [
        await MenuItem.new({
          id: 'theme-light',
          text: t('menu.light', { defaultValue: 'Light' }),
          action: () =>
            window.document.dispatchEvent(
              new CustomEvent('app:set-theme', { detail: 'light' })
            ),
        }),
        await MenuItem.new({
          id: 'theme-dark',
          text: t('menu.dark', { defaultValue: 'Dark' }),
          action: () =>
            window.document.dispatchEvent(
              new CustomEvent('app:set-theme', { detail: 'dark' })
            ),
        }),
        await MenuItem.new({
          id: 'theme-system',
          text: t('menu.system', { defaultValue: 'System' }),
          action: () =>
            window.document.dispatchEvent(
              new CustomEvent('app:set-theme', { detail: 'system' })
            ),
        }),
      ],
    })

    const LANG_NAMES: Record<string, string> = {
      en: 'English',
      zh: '简体中文',
      de: 'Deutsch',
      ja: '日本語',
      ar: 'العربية',
      ko: '한국어',
      es: 'Español',
      fr: 'Français',
    }

    const languageItems = await Promise.all(
      Object.entries(LANG_NAMES).map(([code, name]) =>
        MenuItem.new({
          id: `lang-${code}`,
          text: name,
          // Mirrors the theme items: the menu only announces the intent, and
          // the React side applies *and persists* it. Calling
          // i18n.changeLanguage() from here would switch the session but
          // never reach preferences.json, so the choice died on restart.
          action: () =>
            window.document.dispatchEvent(
              new CustomEvent('app:set-language', { detail: code })
            ),
        })
      )
    )

    const languageSubmenu = await Submenu.new({
      text: t('menu.language', { defaultValue: 'Language' }),
      items: languageItems,
    })

    const settingsSubmenu = await Submenu.new({
      text: t('menu.settings', { defaultValue: 'Settings' }),
      items: [
        await MenuItem.new({
          id: 'preferences',
          text: t('menu.preferences', { defaultValue: 'Settings...' }),
          accelerator: 'CmdOrCtrl+,',
          action: handleOpenPreferences,
        }),
        await PredefinedMenuItem.new({ item: 'Separator' }),
        themeSubmenu,
        languageSubmenu,
      ],
    })

    // Only on macOS: on Windows, Hide leaves no way back to the window, and
    // Quit ends the app without the steps that closing the window takes.
    const macAppItems = isMac
      ? [
          await PredefinedMenuItem.new({ item: 'Separator' }),
          await PredefinedMenuItem.new({
            item: 'Hide',
            text: t('menu.hide', { appName: APP_NAME }),
          }),
          await PredefinedMenuItem.new({
            item: 'HideOthers',
            text: t('menu.hideOthers'),
          }),
          await PredefinedMenuItem.new({
            item: 'ShowAll',
            text: t('menu.showAll'),
          }),
          await PredefinedMenuItem.new({ item: 'Separator' }),
          await PredefinedMenuItem.new({
            item: 'Quit',
            text: t('menu.quit', { appName: APP_NAME }),
          }),
        ]
      : []

    // Build the main application submenu (appears as app name on macOS)
    const appSubmenu = await Submenu.new({
      text: APP_NAME,
      items: [
        await MenuItem.new({
          id: 'about',
          text: t('menu.about', { appName: APP_NAME }),
          action: handleAbout,
        }),
        await PredefinedMenuItem.new({ item: 'Separator' }),
        await MenuItem.new({
          id: 'check-updates',
          text: t('menu.checkForUpdates'),
          action: handleCheckForUpdates,
        }),
        await PredefinedMenuItem.new({ item: 'Separator' }),
        settingsSubmenu,
        ...macAppItems,
      ],
    })

    const fileSubmenu = await Submenu.new({
      text: t('menu.file', { defaultValue: 'File' }),
      items: [
        await MenuItem.new({
          id: 'new-project',
          text: t('menu.newProject', { defaultValue: 'New Project' }),
          accelerator: 'CmdOrCtrl+N',
          action: handleNewProject,
        }),
        await MenuItem.new({
          id: 'open-project',
          text: t('menu.openProject', { defaultValue: 'Open Project...' }),
          accelerator: 'CmdOrCtrl+O',
          action: handleOpenProject,
        }),
        await PredefinedMenuItem.new({ item: 'Separator' }),
        await MenuItem.new({
          id: 'close-project',
          text: t('menu.closeProject', { defaultValue: 'Close Project' }),
          action: handleCloseProject,
        }),
      ],
    })

    const codeSubmenu = await Submenu.new({
      text: t('menu.code', { defaultValue: 'Code' }),
      items: [
        await MenuItem.new({
          id: 'code-window',
          text: t('menu.codeWindow', { defaultValue: 'Open Code Window' }),
          action: () => openCodeWindow(),
        }),
        await MenuItem.new({
          id: 'qualifier-matrix',
          text: t('matrix.open', { defaultValue: 'Open Matrix' }),
          action: () =>
            void openMatrixWindow().catch(error =>
              logger.error('Failed to open the Matrix window', { error })
            ),
        }),
      ],
    })

    const telestrationSubmenu = await Submenu.new({
      text: t('menu.telestration', { defaultValue: 'Telestration' }),
      items: [
        await MenuItem.new({
          id: 'telestration',
          text: t('menu.openTelestration', {
            defaultValue: 'Open Telestration',
          }),
          action: () => openTelestrationWindow(),
        }),
      ],
    })

    const editSubmenu = await Submenu.new({
      text: t('menu.edit'),
      items: [
        await PredefinedMenuItem.new({ item: 'Undo', text: t('menu.undo') }),
        await PredefinedMenuItem.new({ item: 'Redo', text: t('menu.redo') }),
        await PredefinedMenuItem.new({ item: 'Separator' }),
        await PredefinedMenuItem.new({ item: 'Cut', text: t('menu.cut') }),
        await PredefinedMenuItem.new({ item: 'Copy', text: t('menu.copy') }),
        await PredefinedMenuItem.new({ item: 'Paste', text: t('menu.paste') }),
        await PredefinedMenuItem.new({
          item: 'SelectAll',
          text: t('menu.selectAll'),
        }),
      ],
    })

    // On macOS all windows share this menu, but it is built in the main window's
    // page. The system's items act on the window in front; our own would always
    // act on the main window. Elsewhere only the main window has the menu.
    const windowItems = isMac
      ? [
          await PredefinedMenuItem.new({
            item: 'Minimize',
            text: t('menu.minimize'),
          }),
          await PredefinedMenuItem.new({
            item: 'Maximize',
            text: t('menu.zoom'),
          }),
          await PredefinedMenuItem.new({ item: 'Separator' }),
          await PredefinedMenuItem.new({
            item: 'Fullscreen',
            text: t('menu.enterFullscreen'),
          }),
          await PredefinedMenuItem.new({ item: 'Separator' }),
          await PredefinedMenuItem.new({
            item: 'CloseWindow',
            text: t('menu.close', { defaultValue: 'Close Window' }),
          }),
        ]
      : [
          await MenuItem.new({
            id: 'minimize',
            text: t('menu.minimize'),
            accelerator: 'Ctrl+M',
            action: () => getCurrentWindow().minimize(),
          }),
          await MenuItem.new({
            id: 'zoom',
            text: t('menu.zoom'),
            action: () => getCurrentWindow().toggleMaximize(),
          }),
          await PredefinedMenuItem.new({ item: 'Separator' }),
          await MenuItem.new({
            id: 'fullscreen',
            text: t('menu.enterFullscreen'),
            accelerator: 'F11',
            action: async () => {
              const win = getCurrentWindow()
              const isFullscreen = await win.isFullscreen()
              await win.setFullscreen(!isFullscreen)
            },
          }),
          await PredefinedMenuItem.new({ item: 'Separator' }),
          await MenuItem.new({
            id: 'close',
            text: t('menu.close', { defaultValue: 'Close Window' }),
            accelerator: 'Ctrl+W',
            action: () => getCurrentWindow().close(),
          }),
        ]

    const windowSubmenu = await Submenu.new({
      text: t('menu.window'),
      items: windowItems,
    })

    // Help Menu (far right)
    const helpSubmenu = await Submenu.new({
      text: t('menu.help', { defaultValue: 'Help' }),
      items: [
        await MenuItem.new({
          id: 'help-official-website',
          text: t('menu.officialWebsite', { defaultValue: 'Official Website' }),
          action: () => openHelpUrl(HELP_URLS.officialWebsite),
        }),
        await MenuItem.new({
          id: 'help-documentation',
          text: t('menu.documentation', { defaultValue: 'Documentation' }),
          action: () => openHelpUrl(helpCenterUrl(i18n.language)),
        }),
        await MenuItem.new({
          id: 'help-report-issue',
          text: t('menu.reportIssue', { defaultValue: 'Report Issue' }),
          action: () => openHelpUrl(HELP_URLS.reportIssue),
        }),
      ],
    })

    // Build the complete menu
    const menu = await Menu.new({
      items: [
        appSubmenu,
        fileSubmenu,
        codeSubmenu,
        telestrationSubmenu,
        editSubmenu,
        windowSubmenu,
        helpSubmenu,
      ],
    })

    await menu.setAsAppMenu()

    logger.info('Application menu built successfully')
    return menu
  } catch (error) {
    logger.error('Failed to build application menu', { error })
    throw error
  }
}

/**
 * For every window except the main one. Outside macOS a new window takes over
 * the app's menu as a menu bar, and its commands act on the main window: Ctrl+W
 * would close that one. An empty menu replaces it.
 */
export async function removeInheritedMenu(): Promise<void> {
  if (getPlatform() === 'macos') return
  try {
    const empty = await Menu.new({ items: [] })
    await empty.setAsWindowMenu(getCurrentWindow())
  } catch (error) {
    logger.warn('Failed to remove the inherited menu bar', { error })
  }
}

/**
 * Set up a listener to rebuild the menu when the language changes.
 * Returns an unsubscribe function for cleanup.
 */
export function setupMenuLanguageListener(): () => void {
  const handler = async () => {
    logger.info('Language changed, rebuilding menu')
    try {
      await buildAppMenu()
    } catch (error) {
      logger.error('Failed to rebuild menu on language change', { error })
    }
  }
  i18n.on('languageChanged', handler)
  return () => i18n.off('languageChanged', handler)
}

// Menu action handlers

function handleAbout(): void {
  logger.info('About menu item clicked')
  useUIStore.getState().setAboutOpen(true)
}

function handleCheckForUpdates(): void {
  logger.info('Check for Updates menu item clicked')
  // Open the About dialog and trigger an immediate update check so the user
  // gets the full download/install UI instead of a dead-end toast.
  useUIStore.getState().openAboutAndCheckUpdates()
}

function handleOpenPreferences(): void {
  // Pairs with the debug line in use-keyboard-shortcuts: between the two, the
  // log says whether ⌘, reached the native menu, the DOM listener, or neither.
  logger.info('Preferences opened from the native menu (click or ⌘,)')
  useUIStore.getState().setPreferencesOpen(true)
}

function handleNewProject(): void {
  logger.info('New Project menu item clicked')
  useProjectStore.getState().setNewProjectDialogOpen(true)
}

async function handleOpenProject(): Promise<void> {
  logger.info('Open Project menu item clicked')
  await pickAndOpenProject()
}

async function handleCloseProject(): Promise<void> {
  logger.info('Close Project menu item clicked')
  await closeCurrentProject()
}
