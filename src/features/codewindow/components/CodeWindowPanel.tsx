import { useEffect, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { Lock, Unlock, Plus, Wand2, LayoutGrid } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { CodeButton } from './CodeButton'
import { ButtonPropertiesPanel } from './ButtonPropertiesPanel'
import { logger } from '@/lib/logger'
import { onPlaybackSync, emitAnnotationChanged, emitLayoutChanged, emitTogglePlayback, emitStepFrame } from '@/lib/cross-window-sync'
import { DEFAULT_CODE_WINDOW_LAYOUT } from '../defaultLayout'

export function CodeWindowPanel() {
  const { t } = useTranslation()
  const currentProject = useProjectStore(state => state.currentProject)
  const layout = useCodeWindowStore(state => state.layout)
  const isEditMode = useCodeWindowStore(state => state.isEditMode)
  const pendingButtonId = useCodeWindowStore(state => state.pendingButtonId)
  const isLoading = useCodeWindowStore(state => state.isLoading)
  const isDirty = useCodeWindowStore(state => state.isDirty)

  const projectDir = currentProject?.projectDir

  // Listen for playback sync from main window (currentFrame)
  useEffect(() => {
    let unlisten: (() => void) | null = null
    let cancelled = false
    onPlaybackSync(({ currentFrame, isPlaying }) => {
      const store = usePlaybackStore.getState()
      if (store.currentFrame !== currentFrame) store.setCurrentFrame(currentFrame)
      if (store.isPlaying !== isPlaying) store.setPlaying(isPlaying)
    }).then(fn => {
      if (cancelled) fn(); else unlisten = fn
    }).catch(() => {})
    return () => { cancelled = true; unlisten?.() }
  }, [])

  // Spacebar → toggle playback in main window
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return

      switch (e.code) {
        case 'Space':
          e.preventDefault()
          emitTogglePlayback()
          break
        case 'ArrowLeft':
          e.preventDefault()
          emitStepFrame('backward')
          break
        case 'ArrowRight':
          e.preventDefault()
          emitStepFrame('forward')
          break
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  // Load layout on mount
  useEffect(() => {
    if (projectDir) {
      useCodeWindowStore.getState().loadLayout(projectDir)
    }
  }, [projectDir])

  // Auto-save on changes (debounced) + notify main window
  useEffect(() => {
    if (!isDirty || !projectDir) return
    const timer = setTimeout(async () => {
      try {
        await useCodeWindowStore.getState().saveLayout(projectDir)
        emitLayoutChanged({ projectDir })
      } catch (err) {
        logger.error('Failed to auto-save layout', { error: err })
      }
    }, 1000)
    return () => clearTimeout(timer)
  }, [isDirty, projectDir, layout])

  const handleAddButton = useCallback(() => {
    const newButton = {
      id: crypto.randomUUID(),
      label: 'New Code',
      color: '#4CAF50',
      x: 10 + Math.random() * 30,
      y: 10 + Math.random() * 30,
      width: 18,
      height: 8,
      category: 'General',
      subcategory: null,
      parentId: null,
      shortcut: null,
      zIndex: 0,
    }
    useCodeWindowStore.getState().addButton(newButton)
  }, [])

  const handleLoadTemplate = useCallback(async () => {
    if (!projectDir) return
    const store = useCodeWindowStore.getState()
    store.setLayout(DEFAULT_CODE_WINDOW_LAYOUT)
    await store.saveLayout(projectDir)
    emitLayoutChanged({ projectDir })
  }, [projectDir])

  const handleToggleButton = useCallback((buttonId: string) => {
    const { pendingButtonId, pendingAnnotationId, setPending, clearPending } =
      useCodeWindowStore.getState()
    const { layout } = useCodeWindowStore.getState()
    const button = layout?.buttons.find(b => b.id === buttonId)
    if (!button) return

    const project = useProjectStore.getState().currentProject
    if (!project) return

    const currentFrame = usePlaybackStore.getState().currentFrame

    const notifyMain = () => {
      emitAnnotationChanged({ projectDir: project.projectDir, projectId: project.id })
    }

    if (pendingButtonId === buttonId && pendingAnnotationId) {
      // Same button clicked again — close the annotation
      useAnnotationStore.getState().updateAnnotation(project.projectDir, {
        id: pendingAnnotationId,
        projectId: project.id,
        startFrame: null,
        endFrame: currentFrame,
        label: null,
        notes: null,
      })
      clearPending()
      notifyMain()
      logger.info('Code window annotation ended', { buttonId, frame: currentFrame })
    } else {
      // Close previous if any
      if (pendingButtonId && pendingAnnotationId) {
        useAnnotationStore.getState().updateAnnotation(project.projectDir, {
          id: pendingAnnotationId,
          projectId: project.id,
          startFrame: null,
          endFrame: currentFrame,
          label: null,
          notes: null,
        }, true)
      }

      // Start new annotation
      const annotationId = crypto.randomUUID()
      useAnnotationStore.getState().addAnnotation(project.projectDir, {
        id: annotationId,
        projectId: project.id,
        startFrame: currentFrame,
        endFrame: null,
        category: button.category,
        subcategory: button.subcategory,
        label: button.label,
        coderId: 'user',
        schemeVersion: 'codewindow-1.0',
        notes: null,
        tags: null,
      }, false, true) // skipUndo=false, skipContinuity=true
      setPending(buttonId, annotationId)
      notifyMain()
      logger.info('Code window annotation started', { buttonId, frame: currentFrame })
    }
  }, [])

  const handleCanvasClick = useCallback(() => {
    if (isEditMode) {
      useCodeWindowStore.getState().selectButton(null)
    }
  }, [isEditMode])

  if (!currentProject) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-zinc-950 text-zinc-500">
        <p className="text-xs">{t('codeWindow.emptyState', { defaultValue: 'Open a project to use Code Window' })}</p>
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full w-full bg-zinc-950">
      {/* Toolbar */}
      <div className="flex items-center gap-1 px-2 py-1 bg-zinc-900 border-b border-zinc-800 shrink-0">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => useCodeWindowStore.getState().setEditMode(!isEditMode)}
          className={`h-7 text-xs gap-1 ${isEditMode ? 'text-amber-400' : 'text-zinc-400'}`}
          title={isEditMode
            ? t('codeWindow.useMode', { defaultValue: 'Switch to Use Mode' })
            : t('codeWindow.editMode', { defaultValue: 'Switch to Edit Mode' })
          }
        >
          {isEditMode ? <Unlock className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
          {isEditMode
            ? t('codeWindow.editMode', { defaultValue: 'Edit' })
            : t('codeWindow.useMode', { defaultValue: 'Use' })
          }
        </Button>

        {isEditMode && (
          <>
            <div className="w-px h-4 bg-zinc-700" />
            <Button
              variant="ghost"
              size="sm"
              onClick={handleAddButton}
              className="h-7 text-xs text-zinc-400 gap-1"
            >
              <Plus className="h-3.5 w-3.5" />
              {t('codeWindow.addButton', { defaultValue: 'Add' })}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleLoadTemplate}
              className="h-7 text-xs text-zinc-400 gap-1"
            >
              <Wand2 className="h-3.5 w-3.5" />
              {t('codeWindow.loadTemplate', { defaultValue: 'Template' })}
            </Button>
          </>
        )}

        <div className="flex-1" />
        {isDirty && (
          <span className="text-[10px] text-zinc-600 italic">saving...</span>
        )}
      </div>

      {/* Canvas */}
      <div
        className="relative flex-1 min-h-0 overflow-hidden"
        onClick={handleCanvasClick}
      >
        {isLoading && (
          <div className="absolute inset-0 flex items-center justify-center bg-zinc-950/80 z-50">
            <p className="text-xs text-zinc-400">Loading...</p>
          </div>
        )}

        {(!layout || layout.buttons.length === 0) && !isLoading && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-zinc-600">
            <LayoutGrid className="h-10 w-10 mb-3 opacity-30" />
            <p className="text-xs">
              {isEditMode
                ? t('codeWindow.emptyEdit', { defaultValue: 'Click "Add" to create your first code button' })
                : t('codeWindow.emptyUse', { defaultValue: 'Switch to Edit mode to create buttons' })
              }
            </p>
          </div>
        )}

        {layout?.buttons.map(button => (
          <CodeButton
            key={button.id}
            button={button}
            isRecording={pendingButtonId === button.id}
            onToggle={handleToggleButton}
          />
        ))}

        {/* Properties panel overlay (edit mode only) */}
        {isEditMode && <ButtonPropertiesPanel />}
      </div>
    </div>
  )
}
