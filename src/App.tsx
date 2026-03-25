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

function App() {
  // Initialize command system and cleanup on app startup
  useEffect(() => {
    logger.info('🚀 Frontend application starting up')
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

        // 3. Auto-Restore Session - Disabled per user request (and for debugging crash)
        /*
        if (result.status === 'ok' && result.data.last_project_path) {
            const lastPath = result.data.last_project_path
            logger.info('Restoring last session', { path: lastPath })
            
            try {
                // Open project directly
                const project = await commands.openProject(lastPath)
                if (project.status === 'ok') {
                     // Lazy import to set store
                     const { useProjectStore } = await import('./shared/stores/projectStore')
                     useProjectStore.getState().setCurrentProject(project.data)
                     
                     toast.success(`Restored session: ${project.data.name}`)
                }
            } catch (restoreError) {
                logger.warn('Failed to restore last session', { error: restoreError })
            }
        }
        */
      } catch (error) {
        logger.warn('Failed to initialize language or menu', { error })
      }
    }

    initLanguageAndMenu()

    // Clean up old recovery files on startup
    cleanupOldFiles().catch(error => {
      logger.warn('Failed to cleanup old recovery files', { error })
    })

    // Example of logging with context
    logger.info('App environment', {
      isDev: import.meta.env.DEV,
      mode: import.meta.env.MODE,
    })

    // Check for updates disabled temporarily to prevent crash
    /*
    const checkForUpdates = async () => {
       // ... code removed ...
    }
    const updateTimer = setTimeout(checkForUpdates, 5000)
    return () => clearTimeout(updateTimer)
    */
  }, [])

  return (
    <ErrorBoundary>
      <ThemeProvider>
        <MainWindow />
      </ThemeProvider>
    </ErrorBoundary>
  )
}

export default App
