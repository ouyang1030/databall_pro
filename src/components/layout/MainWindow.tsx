import { useCodeWindowAuthority } from '@/features/codewindow/hooks/useCodeWindowAuthority'
import { CommandPalette } from '@/components/command-palette/CommandPalette'
import { AboutDialog } from '@/components/AboutDialog'
import { PerfHud } from '@/shared/components/PerfHud'
import { useEffect, useRef } from 'react'

import { WorkspaceLayout } from '@/components/layout/WorkspaceLayout'
import { AppHeader } from '@/components/layout/AppHeader'
import { StatusBar } from '@/shared/components/StatusBar'
import { NewProjectDialog, WelcomeScreen } from '@/features/project'
import { NewLiveProjectDialog } from '@/features/project/components/NewLiveProjectDialog'
import { DataQualityDialog } from '@/features/analysis/components/DataQualityDialog'
import { useProjectStore } from '@/shared/stores/projectStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { PreferencesDialog } from '@/components/PreferencesDialog'
import { Toaster } from 'sonner'
import { useTheme } from '@/hooks/use-theme'
import { useMainWindowEventListeners } from '@/hooks/useMainWindowEventListeners'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useUIStore } from '@/shared/stores/uiStore'
import {
  emitPlaybackSync,
  emitProjectChanged,
  emitProjectCleared,
  onAnnotationChanged,
  onLayoutChanged,
  onEmbedCodeWindow,
  onRequestCurrentProject,
} from '@/lib/cross-window-sync'
import { logger } from '@/lib/logger'

/**
 * Main application window - Research video annotation tool
 * Shows WelcomeScreen when no project is open, WorkspaceLayout when a project is open.
 * StatusBar fixed at bottom showing application state
 */
export function MainWindow() {
  useCodeWindowAuthority()
  const { theme } = useTheme()
  const currentProject = useProjectStore(state => state.currentProject)
  const dataQualityOpen = useUIStore(state => state.dataQualityOpen)
  const setDataQualityOpen = useUIStore(state => state.setDataQualityOpen)

  // Set up global event listeners (keyboard shortcuts, etc.)
  useMainWindowEventListeners()

  // Broadcast playback frame to Code Window
  const lastEmittedFrame = useRef(-1)
  const currentFrame = usePlaybackStore(state => state.currentFrame)
  const isPlaying = usePlaybackStore(state => state.isPlaying)
  useEffect(() => {
    if (currentFrame !== lastEmittedFrame.current) {
      lastEmittedFrame.current = currentFrame
      emitPlaybackSync({ currentFrame, isPlaying })
    }
  }, [currentFrame, isPlaying])

  // Listen for annotation changes from Code Window → reload annotations
  useEffect(() => {
    let unlisten: (() => void) | null = null
    let cancelled = false
    onAnnotationChanged(({ projectDir, projectId }) => {
      const active = useProjectStore.getState().currentProject
      if (active?.id !== projectId || active.projectDir !== projectDir) return
      void useAnnotationStore
        .getState()
        .loadAnnotations(projectDir, projectId)
        .catch(error => logger.error('Failed to reload annotations', { error }))
    })
      .then(fn => {
        if (cancelled) fn()
        else unlisten = fn
      })
      .catch(error =>
        logger.error('Failed to subscribe to annotation changes', { error })
      )
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [])

  // Listen for layout changes from Code Window → reload shortcuts
  useEffect(() => {
    let unlisten: (() => void) | null = null
    let cancelled = false
    onLayoutChanged(({ projectDir }) => {
      if (useProjectStore.getState().currentProject?.projectDir !== projectDir)
        return
      void useCodeWindowStore
        .getState()
        .loadLayout(projectDir)
        .catch(error => logger.error('Failed to reload code layout', { error }))
    })
      .then(fn => {
        if (cancelled) fn()
        else unlisten = fn
      })
      .catch(error =>
        logger.error('Failed to subscribe to layout changes', { error })
      )
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [])

  // Listen for embed requests from Code Window → toggle embedded mode
  useEffect(() => {
    let unlisten: (() => void) | null = null
    let cancelled = false
    onEmbedCodeWindow(embed => {
      useUIStore.getState().setCodeWindowEmbedded(embed)
    })
      .then(fn => {
        if (cancelled) fn()
        else unlisten = fn
      })
      .catch(error =>
        logger.error('Failed to subscribe to embed changes', { error })
      )
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [])

  // Auxiliary windows (Code Window) ask for the active project on mount when
  // their URL-param fallback fails. Re-broadcasting via the existing
  // `cross:project-changed` / `cross:project-cleared` channels lets them
  // reuse the same loader path. Required on Windows where path encoding in
  // WebviewWindow URLs has been observed to drop the dir.
  useEffect(() => {
    let unlisten: (() => void) | null = null
    let cancelled = false
    onRequestCurrentProject(() => {
      const project = useProjectStore.getState().currentProject
      if (project?.projectDir) {
        emitProjectChanged({ projectDir: project.projectDir })
      } else {
        emitProjectCleared()
      }
    })
      .then(fn => {
        if (cancelled) fn()
        else unlisten = fn
      })
      .catch(error =>
        logger.error('Failed to subscribe to project requests', { error })
      )
    return () => {
      cancelled = true
      unlisten?.()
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
      <PreferencesDialog />
      {/* Dev performance HUD — inert unless enabled (Ctrl+Alt+P). */}
      <PerfHud />
      <NewProjectDialog />
      <NewLiveProjectDialog />
      {/* Auto-opened after a CSV import (trackingStore.importTrackingData). */}
      <DataQualityDialog
        open={dataQualityOpen}
        onOpenChange={setDataQualityOpen}
      />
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
