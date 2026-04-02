import { CommandPalette } from '@/components/command-palette/CommandPalette'
import { AboutDialog } from '@/components/AboutDialog'
import { useEffect } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { getPlatform } from '@/hooks/use-platform'

import { WorkspaceLayout } from '@/components/layout/WorkspaceLayout'
import { AppHeader } from '@/components/layout/AppHeader'
import { StatusBar } from '@/shared/components/StatusBar'
import { NewProjectDialog, WelcomeScreen } from '@/features/project'
import { useProjectStore } from '@/shared/stores/projectStore'
import { Toaster } from 'sonner'
import { useTheme } from '@/hooks/use-theme'
import { useMainWindowEventListeners } from '@/hooks/useMainWindowEventListeners'

/**
 * Main application window - Research video annotation tool
 * Shows WelcomeScreen when no project is open, WorkspaceLayout when a project is open.
 * StatusBar fixed at bottom showing application state
 */
export function MainWindow() {
  const { theme } = useTheme()
  const currentProject = useProjectStore(state => state.currentProject)

  // Set up global event listeners (keyboard shortcuts, etc.)
  useMainWindowEventListeners()

  // Make sure decorations are set on macOS via Rust or JS
  // tauri_plugin_window_state sometimes caches the decorations: false state internally
  useEffect(() => {
    if (getPlatform() === 'macos') {
      getCurrentWindow().setDecorations(true).catch(console.error)
    }
  }, [])

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden bg-background">
      {/* App Header */}
      <AppHeader />

      {/* Show Welcome screen or Workspace based on project state */}
      <div className="flex-1 overflow-hidden flex flex-col">
        {currentProject ? <WorkspaceLayout /> : <WelcomeScreen />}
      </div>

      {/* Status bar - fixed at bottom (only show when project is open) */}
      {currentProject && <StatusBar />}

      {/* Global UI Components (hidden until triggered) */}
      <CommandPalette />
      <AboutDialog />
      <NewProjectDialog />
      <Toaster
        position="bottom-right"
        theme={
          theme === 'dark' ? 'dark' : theme === 'light' ? 'light' : 'system'
        }
        className="toaster group"
        toastOptions={{
          classNames: {
            toast:
              'group toast group-[.toaster]:bg-background group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg',
            description: 'group-[.toast]:text-muted-foreground',
            actionButton:
              'group-[.toast]:bg-primary group-[.toast]:text-primary-foreground',
            cancelButton:
              'group-[.toast]:bg-muted group-[.toast]:text-muted-foreground',
          },
        }}
      />
    </div>
  )
}
