import { useEffect } from 'react'
import { initializeCommandSystem } from './lib/commands'
import { buildAppMenu, setupMenuLanguageListener } from './lib/menu'
import { initializeLanguage } from './i18n/language-init'
import { logger } from './lib/logger'
import { commands } from './lib/tauri-bindings'
import { queryClient } from './lib/query-client'
import { preferencesQueryOptions } from './services/preferences'
import {
  emitRequestCurrentProject,
  onProjectChanged,
  onProjectCleared,
  onLanguageChanged,
} from './lib/cross-window-sync'
import i18n from './i18n/config'
import { getPlatform } from './hooks/use-platform'
import './App.css'
import { MainWindow } from './components/layout/MainWindow'
import { ThemeProvider } from './components/ThemeProvider'
import { ErrorBoundary } from './components/ErrorBoundary'
import { Toaster } from './components/ui/toaster'
import { CodeWindowPanel } from './features/codewindow/components/CodeWindowPanel'
import { TelestrationPanel } from './features/telestration/components/TelestrationPanel'
import { QualifierMatrixWindow } from './features/timeline/components/QualifierMatrixWindow'
import { useProjectStore } from './shared/stores/projectStore'
import { useCodeWindowStore } from './shared/stores/codeWindowStore'
import { Menu } from '@tauri-apps/api/menu'
import { getCurrentWindow } from '@tauri-apps/api/window'

/** Check if this webview is the Code Window (opened with ?window=codewindow) */
const isCodeWindow =
  new URLSearchParams(window.location.search).get('window') === 'codewindow'

/** Check if this webview is the Telestration window (opened with ?window=telestration) */
const isTelestration =
  new URLSearchParams(window.location.search).get('window') === 'telestration'

/** Check if this webview is the qualifier Matrix window (?window=matrix) */
const isMatrixWindow =
  new URLSearchParams(window.location.search).get('window') === 'matrix'

/**
 * What a bare utility window needs: the language, and on Windows no menu
 * bar. Windows gives every new window the app-wide menu set by the main
 * window via Menu.setAsAppMenu(); the macOS menu is app-wide, not per window.
 */
async function initUtilityWindow(name: string): Promise<void> {
  try {
    const prefs = await queryClient.fetchQuery(preferencesQueryOptions)
    await initializeLanguage(prefs.language)
    if (getPlatform() === 'windows') {
      try {
        const empty = await Menu.new({ items: [] })
        await empty.setAsWindowMenu(getCurrentWindow())
      } catch (err) {
        logger.warn(`Failed to clear window menu for ${name}`, { error: err })
      }
    }
  } catch (error) {
    logger.warn(`Failed to initialize the ${name} window`, { error })
  }
}

// The two window flags are what this line is actually for. The full `href`
// used to be logged with it, and the Code Window's carries
// `?projectDir=<absolute path>` — i.e. the user's home directory — into the
// on-disk log. `logger` redacts that now; not logging it is still better.
logger.info('[App] module loaded', {
  isCodeWindow,
  isTelestration,
  isMatrixWindow,
  pathname: window.location.pathname,
  userAgent: navigator.userAgent,
})

function App() {
  // Initialize command system and cleanup on app startup
  useEffect(() => {
    logger.info('🚀 Frontend application starting up')

    // Listen for cross-window language changes
    let langUnlisten: (() => void) | null = null
    onLanguageChanged(lng => {
      if (i18n.language !== lng) {
        i18n.changeLanguage(lng)
      }
    }).then(fn => {
      langUnlisten = fn
    })

    if (isCodeWindow) {
      logger.info('[App] Code Window branch entered')
      const unlisteners: (() => void)[] = []
      // Tracks projectDirs whose `commands.openProject` IPC is currently in
      // flight, so concurrent triggers (URL param + handshake reply landing
      // within the same await window) collapse to a single load. The
      // already-loaded check below covers the post-completion case; this Set
      // covers the truly concurrent case.
      const inFlight = new Set<string>()
      // Code Window needs language + project initialization
      const initCodeWindow = async () => {
        try {
          const prefs = await queryClient.fetchQuery(preferencesQueryOptions)
          await initializeLanguage(prefs.language)

          // Windows: the app-wide menu set by the main window via
          // Menu.setAsAppMenu() gets inherited by every new window as a menu
          // bar at the top. The Code Window should be a bare utility window,
          // so override with an empty menu that hides the menubar. macOS is
          // fine — its menu is app-wide and not per-window.
          if (getPlatform() === 'windows') {
            try {
              const empty = await Menu.new({ items: [] })
              await empty.setAsWindowMenu(getCurrentWindow())
            } catch (err) {
              logger.warn('Failed to clear window menu for Code Window', {
                error: err,
              })
            }
          }

          const loadProject = async (projectDir: string): Promise<boolean> => {
            // Already loaded → no-op.
            if (
              useProjectStore.getState().currentProject?.projectDir ===
              projectDir
            ) {
              return true
            }
            // Currently loading the same dir → no-op (prevents duplicate
            // IPC when URL param and handshake reply race).
            if (inFlight.has(projectDir)) return true
            inFlight.add(projectDir)
            try {
              const projectResult = await commands.openProject(projectDir)
              if (projectResult.status !== 'ok') {
                logger.warn('Code Window: openProject IPC failed', {
                  projectDir,
                  error: projectResult.error,
                })
                return false
              }
              useProjectStore.getState().setCurrentProject(projectResult.data)
              await useCodeWindowStore.getState().loadLayout(projectDir)
              logger.info('Code Window loaded project', {
                name: projectResult.data.name,
              })
              return true
            } catch (err) {
              logger.warn('Code Window: loadProject exception', {
                projectDir,
                error: err,
              })
              return false
            } finally {
              inFlight.delete(projectDir)
            }
          }

          // Start the handshake retry loop. Uses multiple retries with
          // increasing delays to handle slow Windows machines and race
          // conditions where the MainWindow listener isn't ready yet.
          const startHandshakeRetry = () => {
            const delays = [500, 1500, 3000]
            const timers: ReturnType<typeof setTimeout>[] = []
            for (const delay of delays) {
              const timer = setTimeout(async () => {
                if (!useProjectStore.getState().currentProject) {
                  logger.debug(
                    `Code Window handshake retry at ${delay}ms — no project received yet`
                  )
                  emitRequestCurrentProject()
                }
              }, delay)
              timers.push(timer)
            }
            unlisteners.push(() => timers.forEach(t => clearTimeout(t)))
          }

          // Register listeners FIRST so the handshake reply (below) cannot
          // race past us before we're ready to receive it.
          unlisteners.push(
            await onProjectChanged(({ projectDir }) => {
              loadProject(projectDir).catch(err =>
                logger.warn('Code Window failed to follow project change', {
                  error: err,
                })
              )
            }),
            await onProjectCleared(async () => {
              useProjectStore.getState().clearProject()
              useCodeWindowStore.getState().reset()
            })
          )

          // Initial load from URL param (Code Window was opened with a project
          // already active and the parent embedded the dir in the URL).
          const initialProjectDir = new URLSearchParams(
            window.location.search
          ).get('projectDir')

          logger.info('[App] Code Window URL param parse', {
            rawSearch: window.location.search,
            href: window.location.href,
            parsedProjectDir: initialProjectDir,
            parsedProjectDirLen: initialProjectDir?.length ?? 0,
          })

          let loaded = false
          if (initialProjectDir) {
            logger.info('[App] Code Window attempting initial loadProject', {
              initialProjectDir,
            })
            loaded = await loadProject(initialProjectDir)
            logger.info('[App] Code Window initial loadProject result', {
              loaded,
            })
          } else {
            logger.warn(
              '[App] Code Window has no projectDir in URL — handshake fallback only'
            )
          }

          if (!loaded) {
            // Either URL param was empty (Windows path encoding issue) or
            // loadProject failed. Fall back to the cross-window handshake:
            // ask the main window to re-broadcast its current project.
            logger.info(
              '[App] Code Window: URL param load failed or empty, falling back to handshake'
            )
            emitRequestCurrentProject()
            startHandshakeRetry()
          }
        } catch (error) {
          logger.warn('Failed to initialize code window', { error })
        }
      }
      initCodeWindow()
      return () => {
        unlisteners.forEach(fn => fn())
      }
    }

    if (isTelestration) {
      logger.info('[App] Telestration branch entered')
      void initUtilityWindow('Telestration')
      return
    }

    if (isMatrixWindow) {
      logger.info('[App] Matrix window branch entered')
      void initUtilityWindow('Matrix')
      return () => {
        langUnlisten?.()
      }
    }

    initializeCommandSystem()
    logger.debug('Command system initialized')

    // Initialize language based on saved preference or system locale
    const initLanguageAndMenu = async () => {
      try {
        // Load preferences once; the shared query cache warms ThemeProvider's
        // usePreferences so the whole app reads the file a single time.
        const prefs = await queryClient.fetchQuery(preferencesQueryOptions)

        // 1. Setup Language
        await initializeLanguage(prefs.language)

        // 2. Build Menu
        await buildAppMenu()
        logger.debug('Application menu built')
        setupMenuLanguageListener()
      } catch (error) {
        logger.warn('Failed to initialize language or menu', { error })
      }
    }

    initLanguageAndMenu()

    logger.info('App environment', {
      isDev: import.meta.env.DEV,
      mode: import.meta.env.MODE,
    })

    return () => {
      langUnlisten?.()
    }
  }, [])

  if (isCodeWindow) {
    return (
      <ErrorBoundary>
        <ThemeProvider>
          <div className="h-screen w-screen overflow-hidden">
            <CodeWindowPanel />
          </div>
          <Toaster />
        </ThemeProvider>
      </ErrorBoundary>
    )
  }

  if (isTelestration) {
    return (
      <ErrorBoundary>
        <ThemeProvider>
          <div className="h-screen w-screen overflow-hidden">
            <TelestrationPanel />
          </div>
          <Toaster />
        </ThemeProvider>
      </ErrorBoundary>
    )
  }

  if (isMatrixWindow) {
    return (
      <ErrorBoundary>
        <ThemeProvider>
          <div className="h-screen w-screen overflow-hidden">
            <QualifierMatrixWindow />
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
