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
import { check } from '@tauri-apps/plugin-updater'
import i18n from '@/i18n/config'
import { useUIStore } from '@/store/ui-store'
import { useProjectStore } from '@/shared/stores/projectStore'
import { logger } from '@/lib/logger'
import { notifications } from '@/lib/notifications'
import { getPlatform } from '@/hooks/use-platform'
import { openCodeWindow } from '@/lib/code-window'

const APP_NAME = 'Databallpro'

/**
 * Build and set the application menu with translated labels.
 */
export async function buildAppMenu(): Promise<Menu> {
  const t = i18n.t.bind(i18n)

  try {
    const themeSubmenu = await Submenu.new({
      text: t('menu.theme', { defaultValue: 'Theme' }),
      items: [
        await MenuItem.new({
          id: 'theme-light',
          text: t('menu.light', { defaultValue: 'Light' }),
          action: () => window.document.dispatchEvent(new CustomEvent('app:set-theme', { detail: 'light' })),
        }),
        await MenuItem.new({
          id: 'theme-dark',
          text: t('menu.dark', { defaultValue: 'Dark' }),
          action: () => window.document.dispatchEvent(new CustomEvent('app:set-theme', { detail: 'dark' })),
        }),
        await MenuItem.new({
          id: 'theme-system',
          text: t('menu.system', { defaultValue: 'System' }),
          action: () => window.document.dispatchEvent(new CustomEvent('app:set-theme', { detail: 'system' })),
        }),
      ],
    })

    const LANG_NAMES: Record<string, string> = {
      en: 'English',
      zh: '简体中文',
      de: 'Deutsch',
      es: 'Español',
      fr: 'Français',
    }

    const languageItems = await Promise.all(
      Object.entries(LANG_NAMES).map(([code, name]) =>
        MenuItem.new({
          id: `lang-${code}`,
          text: name,
          action: () => i18n.changeLanguage(code),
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
      ],
    })

    // File Menu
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

    // Code Menu
    const codeSubmenu = await Submenu.new({
      text: t('menu.code', { defaultValue: 'Code' }),
      items: [
        await MenuItem.new({
          id: 'code-window',
          text: t('menu.codeWindow', { defaultValue: 'Code Window' }),
          action: () => openCodeWindow(),
        }),
      ],
    })

    // Edit Menu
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

    // Window Menu
    const windowSubmenu = await Submenu.new({
      text: t('menu.window'),
      items: [
        await MenuItem.new({
          id: 'minimize',
          text: t('menu.minimize'),
          accelerator: 'CmdOrCtrl+M',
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
          accelerator: getPlatform() === 'macos' ? 'Cmd+Ctrl+F' : 'F11',
          action: async () => {
            const win = getCurrentWindow()
            const isFullscreen = await win.isFullscreen()
            await win.setFullscreen(!isFullscreen)
          },
        }),
        await PredefinedMenuItem.new({ item: 'Separator' }),
        await MenuItem.new({
          id: 'close',
          text: t('menu.close'),
          accelerator: 'CmdOrCtrl+W',
          action: () => getCurrentWindow().close(),
        }),
      ],
    })

    // Build the complete menu
    const menu = await Menu.new({
      items: [appSubmenu, fileSubmenu, codeSubmenu, editSubmenu, windowSubmenu],
    })

    // Set as the application menu
    await menu.setAsAppMenu()

    logger.info('Application menu built successfully')
    return menu
  } catch (error) {
    logger.error('Failed to build application menu', { error })
    throw error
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

async function handleCheckForUpdates(): Promise<void> {
  logger.info('Check for Updates menu item clicked')
  try {
    const update = await check()
    if (update) {
      notifications.info(
        'Update Available',
        `Version ${update.version} is available`
      )
    } else {
      notifications.success('Up to Date', 'You are running the latest version')
    }
  } catch (error) {
    logger.error('Update check failed', { error })
    notifications.error('Update Check Failed', 'Could not check for updates')
  }
}

function handleOpenPreferences(): void {
  logger.info('Preferences menu item clicked')
  useUIStore.getState().setPreferencesOpen(true)
}

function handleNewProject(): void {
  logger.info('New Project menu item clicked')
  useProjectStore.getState().setNewProjectDialogOpen(true)
}

async function handleOpenProject(): Promise<void> {
  logger.info('Open Project menu item clicked')
  const { open: openDialog } = await import('@tauri-apps/plugin-dialog')
  const { invoke } = await import('@tauri-apps/api/core')
  const { toast } = await import('sonner')

  const result = await openDialog({
    directory: true,
    multiple: false,
    title: 'Select Project Folder',
  })
  if (!result) return

  try {
    const project = await invoke<import('@/lib/bindings').Project>('open_project', {
      projectDir: result,
    })
    useProjectStore.getState().setCurrentProject(project)
    useProjectStore.getState().addRecentProject(result)

    const { useTrackingStore } = await import('@/shared/stores/trackingStore')
    const { reset: resetTracking, initFromProject, loadFullTrackingData } =
      useTrackingStore.getState()
    resetTracking()
    initFromProject(project)

    const { useAnnotationStore } = await import('@/shared/stores/annotationStore')
    const { loadAnnotations, clearAnnotations } = useAnnotationStore.getState()
    clearAnnotations()
    await loadAnnotations(result, project.id)
    await loadFullTrackingData()

    toast.success(`Opened "${project.name}"`)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to open project'
    const { toast } = await import('sonner')
    toast.error(message)
  }
}

async function handleCloseProject(): Promise<void> {
  logger.info('Close Project menu item clicked')
  useProjectStore.getState().clearProject()
  const { useTrackingStore } = await import('@/shared/stores/trackingStore')
  useTrackingStore.getState().reset()
}
