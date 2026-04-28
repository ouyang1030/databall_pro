import { useEffect } from 'react'
import { initializeCommandSystem } from './lib/commands'
import { buildAppMenu, setupMenuLanguageListener } from './lib/menu'
import { initializeLanguage } from './i18n/language-init'
import { logger } from './lib/logger'
import { cleanupOldFiles } from './lib/recovery'
import { commands } from './lib/tauri-bindings'
import { onProjectChanged, onProjectCleared } from './lib/cross-window-sync'
import { getPlatform } from './hooks/use-platform'
import './App.css'
import { MainWindow } from './components/layout/MainWindow'
import { ThemeProvider } from './components/ThemeProvider'
import { ErrorBoundary } from './components/ErrorBoundary'
import { CodeWindowPanel } from './features/codewindow/components/CodeWindowPanel'

/** Check if this webview is the Code Window (opened with ?window=codewindow) */
const isCodeWindow =
  new URLSearchParams(window.location.search).get('window') === 'codewindow'

function App() {
  // Initialize command system and cleanup on app startup
  useEffect(() => {
    logger.info('🚀 Frontend application starting up')

    if (isCodeWindow) {
      const unlisteners: (() => void)[] = []
      // Code Window needs language + project initialization
      const initCodeWindow = async () => {
        try {
          const result = await commands.loadPreferences()
          const savedLanguage =
            result.status === 'ok' ? result.data.language : null
          await initializeLanguage(savedLanguage)

          // Windows: the app-wide menu set by the main window via
          // Menu.setAsAppMenu() gets inherited by every new window as a menu
          // bar at the top. The Code Window should be a bare utility window,
          // so override with an empty menu that hides the menubar. macOS is
          // fine — its menu is app-wide and not per-window.
          if (getPlatform() === 'windows') {
            try {
              const { Menu } = await import('@tauri-apps/api/menu')
              const { getCurrentWindow } =
                await import('@tauri-apps/api/window')
              const empty = await Menu.new({ items: [] })
              await empty.setAsWindowMenu(getCurrentWindow())
            } catch (err) {
              logger.warn('Failed to clear window menu for Code Window', {
                error: err,
              })
            }
          }

          const loadProject = async (projectDir: string) => {
            const projectResult = await commands.openProject(projectDir)
            if (projectResult.status !== 'ok') return
            const { useProjectStore } =
              await import('./shared/stores/projectStore')
            useProjectStore.getState().setCurrentProject(projectResult.data)
            const { useCodeWindowStore } =
              await import('./shared/stores/codeWindowStore')
            await useCodeWindowStore.getState().loadLayout(projectDir)
            logger.info('Code Window loaded project', {
              name: projectResult.data.name,
            })
          }

          // Initial load from URL param (if Code Window was opened with a project already active)
          const initialProjectDir = new URLSearchParams(
            window.location.search
          ).get('projectDir')
          if (initialProjectDir) {
            await loadProject(initialProjectDir)
          }

          // Follow project changes from the main window
          unlisteners.push(
            await onProjectChanged(({ projectDir }) => {
              loadProject(projectDir).catch(err =>
                logger.warn('Code Window failed to follow project change', {
                  error: err,
                })
              )
            }),
            await onProjectCleared(async () => {
              const { useProjectStore } =
                await import('./shared/stores/projectStore')
              useProjectStore.getState().clearProject()
              const { useCodeWindowStore } =
                await import('./shared/stores/codeWindowStore')
              useCodeWindowStore.getState().reset()
            })
          )
        } catch (error) {
          logger.warn('Failed to initialize code window', { error })
        }
      }
      initCodeWindow()
      return () => {
        unlisteners.forEach(fn => fn())
      }
    }

    initializeCommandSystem()
    logger.debug('Command system initialized')

    // Initialize language based on saved preference or system locale
    const initLanguageAndMenu = async () => {
      try {
        // Load preferences
        const result = await commands.loadPreferences()

        // 1. Setup Language
        const savedLanguage =
          result.status === 'ok' ? result.data.language : null
        await initializeLanguage(savedLanguage)

        // 2. Build Menu
        await buildAppMenu()
        logger.debug('Application menu built')
        setupMenuLanguageListener()
      } catch (error) {
        logger.warn('Failed to initialize language or menu', { error })
      }
    }

    initLanguageAndMenu()

    // Clean up old recovery files on startup
    cleanupOldFiles().catch(error => {
      logger.warn('Failed to cleanup old recovery files', { error })
    })

    logger.info('App environment', {
      isDev: import.meta.env.DEV,
      mode: import.meta.env.MODE,
    })
  }, [])

  if (isCodeWindow) {
    return (
      <ErrorBoundary>
        <ThemeProvider>
          <div className="h-screen w-screen overflow-hidden">
            <CodeWindowPanel />
          </div>
        </ThemeProvider>
      </ErrorBoundary>
    )
  }

  return (
    <ErrorBoundary>
      <ThemeProvider>
        <MainWindow />
      </ThemeProvider>
    </ErrorBoundary>
  )
}

export default App
