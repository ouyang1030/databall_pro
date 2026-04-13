import { useEffect } from 'react'
import { initializeCommandSystem } from './lib/commands'
import { buildAppMenu, setupMenuLanguageListener } from './lib/menu'
import { initializeLanguage } from './i18n/language-init'
import { logger } from './lib/logger'
import { cleanupOldFiles } from './lib/recovery'
import { commands } from './lib/tauri-bindings'
import './App.css'
import { MainWindow } from './components/layout/MainWindow'
import { ThemeProvider } from './components/ThemeProvider'
import { ErrorBoundary } from './components/ErrorBoundary'
import { CodeWindowPanel } from './features/codewindow/components/CodeWindowPanel'

/** Check if this webview is the Code Window (opened with ?window=codewindow) */
const isCodeWindow = new URLSearchParams(window.location.search).get('window') === 'codewindow'

function App() {
  // Initialize command system and cleanup on app startup
  useEffect(() => {
    logger.info('🚀 Frontend application starting up')

    if (isCodeWindow) {
      // Code Window needs language + project initialization
      const initCodeWindow = async () => {
        try {
          const result = await commands.loadPreferences()
          const savedLanguage = result.status === 'ok' ? result.data.language : null
          await initializeLanguage(savedLanguage)

          // Load project from URL param so stores have context
          const projectDir = new URLSearchParams(window.location.search).get('projectDir')
          if (projectDir) {
            const { useProjectStore } = await import('./shared/stores/projectStore')
            const projectResult = await commands.openProject(projectDir)
            if (projectResult.status === 'ok') {
              useProjectStore.getState().setCurrentProject(projectResult.data)
              logger.info('Code Window loaded project', { name: projectResult.data.name })
            }
          }
        } catch (error) {
          logger.warn('Failed to initialize code window', { error })
        }
      }
      initCodeWindow()
      return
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
