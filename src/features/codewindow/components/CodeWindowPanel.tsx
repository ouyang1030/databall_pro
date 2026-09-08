import { useEffect, useState, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Lock,
  Unlock,
  Plus,
  Wand2,
  LayoutGrid,
  Pin,
  PinOff,
  PictureInPicture2,
  PictureInPicture,
} from 'lucide-react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { Button } from '@/components/ui/button'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { CodeButton } from './CodeButton'
import { ButtonPropertiesPanel } from './ButtonPropertiesPanel'
import { logger } from '@/lib/logger'
import {
  onPlaybackSync,
  emitAnnotationChanged,
  emitLayoutChanged,
  emitTogglePlayback,
  emitStepFrame,
  emitEmbedCodeWindow,
} from '@/lib/cross-window-sync'
import { openCodeWindow } from '@/lib/code-window'
import { DEFAULT_CODE_WINDOW_LAYOUT } from '../defaultLayout'
import { TACTICAL_PHASES_LAYOUT } from '../tacticalPhasesLayout'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

interface CodeWindowPanelProps {
  embedded?: boolean
}

export function CodeWindowPanel({
  embedded = false,
}: CodeWindowPanelProps = {}) {
  const { t } = useTranslation()
  const currentProject = useProjectStore(state => state.currentProject)
  const layout = useCodeWindowStore(state => state.layout)
  const isEditMode = useCodeWindowStore(state => state.isEditMode)
  const pendingButtonId = useCodeWindowStore(state => state.pendingButtonId)
  const isLoading = useCodeWindowStore(state => state.isLoading)
  const isDirty = useCodeWindowStore(state => state.isDirty)
  const selectedButtonIds = useCodeWindowStore(
    state => state.selectedButtonIds || []
  )
  const [isPinned, setIsPinned] = useState(false)
  const hasDragged = useRef(false)

  // Marquee drag selection state
  const [marquee, setMarquee] = useState<{
    startX: number
    startY: number
    currentX: number
    currentY: number
    active: boolean
  } | null>(null)

  const projectDir = currentProject?.projectDir

  const handleTogglePin = async () => {
    try {
      const next = !isPinned
      await getCurrentWindow().setAlwaysOnTop(next)
      setIsPinned(next)
    } catch (err) {
      logger.error('Failed to toggle pin', { error: err })
    }
  }

  const handleToggleEmbed = async () => {
    try {
      if (embedded) {
        useUIStore.getState().setCodeWindowEmbedded(false)
        await openCodeWindow()
      } else {
        emitEmbedCodeWindow(true)
        await getCurrentWindow().close()
      }
    } catch (err) {
      logger.error('Failed to toggle embed', { error: err })
    }
  }

  // Listen for playback sync from main window (currentFrame) — standalone only
  useEffect(() => {
    if (embedded) return
    let unlisten: (() => void) | null = null
    let cancelled = false
    onPlaybackSync(({ currentFrame, isPlaying }) => {
      const store = usePlaybackStore.getState()
      if (store.currentFrame !== currentFrame)
        store.setCurrentFrame(currentFrame)
      if (store.isPlaying !== isPlaying) store.setPlaying(isPlaying)
    })
      .then(fn => {
        if (cancelled) fn()
        else unlisten = fn
      })
      .catch(error =>
        logger.error('Failed to subscribe to playback sync', { error })
      )
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [embedded])

  // Sync window title with current project and language (standalone window only)
  useEffect(() => {
    if (embedded) return
    const baseTitle = t('codeWindow.title', { defaultValue: 'Code Window' })
    const title = currentProject
      ? `${baseTitle} — ${currentProject.name}`
      : baseTitle
    getCurrentWindow()
      .setTitle(title)
      .catch(err => {
        logger.warn('Failed to set Code Window title', { error: err })
      })
  }, [embedded, currentProject, t])

  // Spacebar & Arrow keys → toggle playback / step frames in main window — standalone only
  useEffect(() => {
    if (embedded) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      )
        return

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
  }, [embedded])

  // Load layout on mount (standalone only; main window loads its own copy)
  useEffect(() => {
    if (embedded) return
    if (projectDir) {
      void useCodeWindowStore
        .getState()
        .loadLayout(projectDir)
        .catch(error => logger.error('Failed to load layout', { error }))
    }
  }, [projectDir, embedded])

  // Auto-save on changes (debounced) + notify main window
  useEffect(() => {
    if (!isDirty || !projectDir) return
    const timer = setTimeout(async () => {
      try {
        await useCodeWindowStore.getState().saveLayout(projectDir)
        if (!embedded) emitLayoutChanged({ projectDir })
      } catch (err) {
        logger.error('Failed to auto-save layout', { error: err })
      }
    }, 1000)
    return () => clearTimeout(timer)
  }, [isDirty, projectDir, layout, embedded])

  // Keyboard shortcuts in Edit Mode: Undo/Redo, Delete, Copy (Cmd+C),
  // Paste (Cmd+V)
  useEffect(() => {
    if (!isEditMode) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      )
        return

      const isMod = e.metaKey || e.ctrlKey

      // Undo belongs to this window only when it IS the window: the main
      // window routes the same keystroke through `useAnnotationEditing`,
      // which arbitrates between the layout and annotation histories. The
      // standalone Code Window renders no such hook, so without this the
      // shortcut does nothing exactly where layouts get edited.
      if (!embedded && isMod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        const store = useCodeWindowStore.getState()
        if (e.shiftKey) store.redo()
        else store.undo()
        return
      }

      if (e.key === 'Backspace' || e.key === 'Delete') {
        const store = useCodeWindowStore.getState()
        if (store.selectedButtonIds.length > 0) {
          e.preventDefault()
          store.deleteSelectedButtons()
        }
      }

      if (isMod && e.key === 'c') {
        const store = useCodeWindowStore.getState()
        if (store.selectedButtonIds.length > 0) {
          e.preventDefault()
          store.copySelectedButtons()
        }
      }

      if (isMod && e.key === 'v') {
        const store = useCodeWindowStore.getState()
        if (store.clipboard.length > 0) {
          e.preventDefault()
          store.pasteButtons()
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isEditMode, embedded])

  const handleAddButton = (type: 'tag' | 'text' = 'tag') => {
    const isText = type === 'text'
    const newButton = {
      id: crypto.randomUUID(),
      label: isText ? 'Group Header' : 'New Tag',
      color: isText ? '#3F51B5' : '#4CAF50',
      x: 10 + Math.random() * 30,
      y: 10 + Math.random() * 30,
      width: isText ? 20 : 18,
      height: isText ? 6 : 8,
      category: 'Attacking',
      subcategory: null,
      parentId: null,
      shortcut: null,
      zIndex: 0,
      buttonType: type,
    }
    useCodeWindowStore.getState().addButton(newButton)
  }

  const handleLoadTemplate = async (type: 'default' | 'tactical') => {
    if (!projectDir) return
    const store = useCodeWindowStore.getState()
    const targetLayout =
      type === 'tactical' ? TACTICAL_PHASES_LAYOUT : DEFAULT_CODE_WINDOW_LAYOUT
    store.setLayout(targetLayout)
    try {
      await store.saveLayout(projectDir)
      emitLayoutChanged({ projectDir })
    } catch (error) {
      logger.error('Failed to save layout template', { error })
    }
  }

  const handleToggleButton = (buttonId: string) => {
    const { pendingButtonId, pendingAnnotationId, setPending, clearPending } =
      useCodeWindowStore.getState()
    const { layout } = useCodeWindowStore.getState()
    const button = layout?.buttons.find(b => b.id === buttonId)
    if (!button || button.buttonType === 'text') return

    const project = useProjectStore.getState().currentProject
    if (!project) return

    const currentFrame = usePlaybackStore.getState().currentFrame

    const notifyMain = () => {
      emitAnnotationChanged({
        projectDir: project.projectDir,
        projectId: project.id,
      })
    }

    if (pendingButtonId === buttonId && pendingAnnotationId) {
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
      logger.info('Code window annotation ended', {
        buttonId,
        frame: currentFrame,
      })
    } else {
      if (pendingButtonId && pendingAnnotationId) {
        useAnnotationStore.getState().updateAnnotation(
          project.projectDir,
          {
            id: pendingAnnotationId,
            projectId: project.id,
            startFrame: null,
            endFrame: currentFrame,
            label: null,
            notes: null,
          },
          true
        )
      }

      const annotationId = crypto.randomUUID()
      useAnnotationStore.getState().addAnnotation(
        project.projectDir,
        {
          id: annotationId,
          projectId: project.id,
          startFrame: currentFrame,
          endFrame: null,
          category: button.category,
          subcategory: button.subcategory,
          label: (() => {
            if (!button.subcategory) return button.label
            const normLabel = button.label
              .toLowerCase()
              .replace(/[^a-z0-9]/g, '')
            const normSub = button.subcategory
              .toLowerCase()
              .replace(/[^a-z0-9]/g, '')
            if (
              normLabel === normSub ||
              (normLabel === 'delayrecovery' && normSub === 'delayandrecovery')
            ) {
              return ''
            }
            return button.label
          })(),
          coderId: 'user',
          schemeVersion: 'codewindow-1.0',
          notes: null,
          tags: null,
        },
        false,
        true
      )
      setPending(buttonId, annotationId)
      notifyMain()
      logger.info('Code window annotation started', {
        buttonId,
        frame: currentFrame,
      })
    }
  }

  // Alignment options
  const handleAlignLeft = () => {
    const store = useCodeWindowStore.getState()
    const selectedButtons =
      store.layout?.buttons.filter(b => selectedButtonIds.includes(b.id)) || []
    if (selectedButtons.length < 2) return
    const minX = Math.min(...selectedButtons.map(b => b.x))
    store.beginGesture()
    for (const b of selectedButtons) {
      store.updateButton(b.id, { x: minX })
    }
    store.commitGesture()
  }

  const handleAlignTop = () => {
    const store = useCodeWindowStore.getState()
    const selectedButtons =
      store.layout?.buttons.filter(b => selectedButtonIds.includes(b.id)) || []
    if (selectedButtons.length < 2) return
    const minY = Math.min(...selectedButtons.map(b => b.y))
    store.beginGesture()
    for (const b of selectedButtons) {
      store.updateButton(b.id, { y: minY })
    }
    store.commitGesture()
  }

  const handleAlignSameSize = () => {
    const store = useCodeWindowStore.getState()
    const selectedButtons =
      store.layout?.buttons.filter(b => selectedButtonIds.includes(b.id)) || []
    if (selectedButtons.length < 2) return

    let targetWidth = 0
    let targetHeight = 0

    const primaryId = store.selectedButtonId
    const primary = selectedButtons.find(b => b.id === primaryId)
    if (primary) {
      targetWidth = primary.width
      targetHeight = primary.height
    } else {
      targetWidth =
        selectedButtons.reduce((sum, b) => sum + b.width, 0) /
        selectedButtons.length
      targetHeight =
        selectedButtons.reduce((sum, b) => sum + b.height, 0) /
        selectedButtons.length
    }

    store.beginGesture()
    for (const b of selectedButtons) {
      const width = Math.min(targetWidth, 100 - b.x)
      const height = Math.min(targetHeight, 100 - b.y)
      store.updateButton(b.id, { width, height })
    }
    store.commitGesture()
  }

  const handleAlignGrid = () => {
    const store = useCodeWindowStore.getState()
    const selectedButtons =
      store.layout?.buttons.filter(b => selectedButtonIds.includes(b.id)) || []
    if (selectedButtons.length < 2) return

    store.beginGesture()
    const xs = selectedButtons.map(b => b.x)
    const ys = selectedButtons.map(b => b.y)
    const minX = Math.min(...xs)
    const maxX = Math.max(...selectedButtons.map(b => b.x + b.width))
    const minY = Math.min(...ys)
    const maxY = Math.max(...selectedButtons.map(b => b.y + b.height))

    const avgHeight =
      selectedButtons.reduce((sum, b) => sum + b.height, 0) /
      selectedButtons.length
    const sorted = [...selectedButtons].sort((a, b) => {
      if (Math.abs(a.y - b.y) < avgHeight / 2) {
        return a.x - b.x
      }
      return a.y - b.y
    })

    const N = sorted.length
    const cols = Math.ceil(Math.sqrt(N))

    const W = Math.max(10, maxX - minX)
    const H = Math.max(10, maxY - minY)

    let finalCols = cols
    if (W > H * 2.5) {
      finalCols = N
    } else if (H > W * 2.5) {
      finalCols = 1
    }

    const avgWidth =
      selectedButtons.reduce((sum, b) => sum + b.width, 0) /
      selectedButtons.length
    const gap = 1 // 1% gap

    for (let i = 0; i < N; i++) {
      const col = i % finalCols
      const row = Math.floor(i / finalCols)

      const x = minX + col * (avgWidth + gap)
      const y = minY + row * (avgHeight + gap)

      const finalX = Math.max(0, Math.min(100 - avgWidth, x))
      const finalY = Math.max(0, Math.min(100 - avgHeight, y))

      const btn = sorted[i]
      if (btn) {
        store.updateButton(btn.id, {
          x: finalX,
          y: finalY,
          width: avgWidth,
          height: avgHeight,
        })
      }
    }
    store.commitGesture()
  }

  // Marquee canvas handlers
  const handleCanvasPointerDown = (e: React.PointerEvent) => {
    if (!isEditMode) return
    if (e.button !== 0) return // Left click only

    const target = e.target as HTMLElement
    if (
      target.closest('button') ||
      target.closest('.properties-panel') ||
      target.closest('input') ||
      target.closest('[role="menu"]')
    ) {
      return
    }

    e.preventDefault()

    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - rect.left
    const y = e.clientY - rect.top

    hasDragged.current = false

    setMarquee({
      startX: x,
      startY: y,
      currentX: x,
      currentY: y,
      active: true,
    })

    const isModifier = e.ctrlKey || e.metaKey || e.shiftKey
    if (!isModifier) {
      useCodeWindowStore.getState().selectButton(null)
    }

    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const handleCanvasPointerMove = (e: React.PointerEvent) => {
    if (!marquee || !marquee.active) return
    e.preventDefault()

    const rect = e.currentTarget.getBoundingClientRect()
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left))
    const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top))

    const dx = Math.abs(x - marquee.startX)
    const dy = Math.abs(y - marquee.startY)
    if (dx > 3 || dy > 3) {
      hasDragged.current = true
    }

    setMarquee(m => (m ? { ...m, currentX: x, currentY: y } : null))

    const left = Math.min(marquee.startX, x)
    const top = Math.min(marquee.startY, y)
    const right = Math.max(marquee.startX, x)
    const bottom = Math.max(marquee.startY, y)

    const selectLeftPct = (left / rect.width) * 100
    const selectTopPct = (top / rect.height) * 100
    const selectRightPct = (right / rect.width) * 100
    const selectBottomPct = (bottom / rect.height) * 100

    if (layout) {
      const selectedIds: string[] = []
      for (const b of layout.buttons) {
        const bLeft = b.x
        const bRight = b.x + b.width
        const bTop = b.y
        const bBottom = b.y + b.height

        const overlaps =
          bLeft < selectRightPct &&
          bRight > selectLeftPct &&
          bTop < selectBottomPct &&
          bBottom > selectTopPct

        if (overlaps) {
          selectedIds.push(b.id)
        }
      }
      useCodeWindowStore.getState().setSelectedButtonIds(selectedIds)
    }
  }

  const handleCanvasPointerUp = (e: React.PointerEvent) => {
    if (marquee?.active) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    setMarquee(null)
  }

  const handleCanvasClick = (e: React.MouseEvent) => {
    if (isEditMode && !hasDragged.current) {
      const target = e.target as HTMLElement
      if (
        !target.closest('button') &&
        !target.closest('.properties-panel') &&
        !target.closest('input')
      ) {
        useCodeWindowStore.getState().selectButton(null)
      }
    }
  }

  if (!currentProject) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-workspace text-foreground-subtle">
        <p className="text-xs">
          {t('codeWindow.emptyState', {
            defaultValue: 'Open a project to use Code Window',
          })}
        </p>
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full w-full bg-workspace">
      {/* Toolbar */}
      <div className="flex items-center gap-1 px-2 py-1 bg-panel border-b border-border shrink-0">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => useCodeWindowStore.getState().setEditMode(!isEditMode)}
          className={`h-7 text-xs gap-1 ${isEditMode ? 'text-amber-400' : 'text-muted-foreground'}`}
          title={
            isEditMode
              ? t('codeWindow.switchToUseMode', {
                  defaultValue: 'Switch to Use Mode',
                })
              : t('codeWindow.switchToEditMode', {
                  defaultValue: 'Switch to Edit Mode',
                })
          }
        >
          {isEditMode ? (
            <Unlock className="h-3.5 w-3.5" />
          ) : (
            <Lock className="h-3.5 w-3.5" />
          )}
          {isEditMode
            ? t('codeWindow.editMode', { defaultValue: 'Edit' })
            : t('codeWindow.useMode', { defaultValue: 'Use' })}
        </Button>

        {isEditMode && (
          <>
            <div className="w-px h-4 bg-panel-active" />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs text-muted-foreground gap-1 hover:text-foreground"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t('codeWindow.addButton', { defaultValue: 'Add' })}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="w-44 bg-panel border-divider-strong text-foreground"
              >
                <DropdownMenuItem
                  onClick={() => handleAddButton('tag')}
                  className="text-xs cursor-pointer focus:bg-panel-hover"
                >
                  {t('codeWindow.addTagButton', { defaultValue: 'Add Tag' })}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => handleAddButton('text')}
                  className="text-xs cursor-pointer focus:bg-panel-hover"
                >
                  {t('codeWindow.addTextHeader', {
                    defaultValue: 'Add Group Header',
                  })}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}

        {isEditMode && selectedButtonIds.length > 1 && (
          <>
            <div className="w-px h-4 bg-panel-active" />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs text-amber-400 gap-1 font-medium bg-amber-950/20 border border-amber-900/50 hover:bg-amber-950/40 hover:text-amber-300"
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                  {t('codeWindow.alignDropdown', {
                    defaultValue: 'Align / Tidy',
                  })}
                  <span className="ml-0.5 px-1 bg-amber-500/20 rounded text-[10px]">
                    {selectedButtonIds.length}
                  </span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="w-48 bg-panel border-border text-foreground"
              >
                <DropdownMenuItem
                  onClick={handleAlignLeft}
                  className="focus:bg-panel-hover focus:text-foreground cursor-pointer flex items-center gap-2"
                >
                  <svg
                    className="w-3.5 h-3.5 text-muted-foreground"
                    viewBox="0 0 16 16"
                    fill="currentColor"
                  >
                    <rect x="2" y="2" width="2" height="12" rx="0.5" />
                    <rect x="6" y="4" width="8" height="2" rx="0.5" />
                    <rect x="6" y="8" width="6" height="2" rx="0.5" />
                  </svg>
                  <span>
                    {t('codeWindow.alignLeft', { defaultValue: 'Align Left' })}
                  </span>
                </DropdownMenuItem>

                <DropdownMenuItem
                  onClick={handleAlignTop}
                  className="focus:bg-panel-hover focus:text-foreground cursor-pointer flex items-center gap-2"
                >
                  <svg
                    className="w-3.5 h-3.5 text-muted-foreground"
                    viewBox="0 0 16 16"
                    fill="currentColor"
                  >
                    <rect x="2" y="2" width="12" height="2" rx="0.5" />
                    <rect x="4" y="6" width="2" height="8" rx="0.5" />
                    <rect x="8" y="6" width="2" height="6" rx="0.5" />
                  </svg>
                  <span>
                    {t('codeWindow.alignTop', { defaultValue: 'Align Top' })}
                  </span>
                </DropdownMenuItem>

                <DropdownMenuItem
                  onClick={handleAlignSameSize}
                  className="focus:bg-panel-hover focus:text-foreground cursor-pointer flex items-center gap-2"
                >
                  <svg
                    className="w-3.5 h-3.5 text-muted-foreground"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <rect x="2" y="2" width="5" height="5" rx="1" />
                    <rect x="9" y="9" width="5" height="5" rx="1" />
                    <path d="M7 4.5h2M4.5 7v2" strokeLinecap="round" />
                  </svg>
                  <span>
                    {t('codeWindow.makeSameSize', {
                      defaultValue: 'Equalize Size',
                    })}
                  </span>
                </DropdownMenuItem>

                <DropdownMenuItem
                  onClick={handleAlignGrid}
                  className="focus:bg-panel-hover focus:text-foreground cursor-pointer flex items-center gap-2"
                >
                  <LayoutGrid className="w-3.5 h-3.5 text-muted-foreground" />
                  <span>
                    {t('codeWindow.tidyGrid', {
                      defaultValue: 'Tidy Grid Layout',
                    })}
                  </span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}

        <div className="flex-1" />
        {isDirty && (
          <span className="text-[10px] text-foreground-subtle italic">
            saving...
          </span>
        )}
        {isEditMode && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 text-xs text-muted-foreground gap-1"
              >
                <Wand2 className="h-3.5 w-3.5" />
                {t('codeWindow.loadTemplate', { defaultValue: 'Template' })}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-48 bg-panel border-border text-foreground"
            >
              <DropdownMenuItem
                onClick={() => handleLoadTemplate('default')}
                className="focus:bg-panel-hover focus:text-foreground cursor-pointer"
              >
                <span>
                  {t('codeWindow.eventTemplate', {
                    defaultValue: 'Event Template',
                  })}
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => handleLoadTemplate('tactical')}
                className="focus:bg-panel-hover focus:text-foreground cursor-pointer"
              >
                <span>
                  {t('codeWindow.tacticalTemplate', {
                    defaultValue: 'Tactical Phases Layout',
                  })}
                </span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {!isEditMode && (
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleToggleEmbed}
              className={`h-7 w-7 p-0 ${embedded ? 'text-amber-400' : 'text-muted-foreground'}`}
              title={
                embedded
                  ? t('codeWindow.detachWindow', {
                      defaultValue: 'Detach to Separate Window',
                    })
                  : t('codeWindow.embedWindow', {
                      defaultValue: 'Embed into Pitch Panel',
                    })
              }
            >
              {embedded ? (
                <PictureInPicture className="h-3.5 w-3.5" />
              ) : (
                <PictureInPicture2 className="h-3.5 w-3.5" />
              )}
            </Button>
            {!embedded && (
              <Button
                variant="ghost"
                size="sm"
                onClick={handleTogglePin}
                className={`h-7 w-7 p-0 ${isPinned ? 'text-amber-400' : 'text-muted-foreground'}`}
                title={
                  isPinned
                    ? t('codeWindow.unpinWindow', {
                        defaultValue: 'Unpin Window',
                      })
                    : t('codeWindow.pinWindow', {
                        defaultValue: 'Pin Window (Always on Top)',
                      })
                }
              >
                {isPinned ? (
                  <Pin className="h-3.5 w-3.5" />
                ) : (
                  <PinOff className="h-3.5 w-3.5" />
                )}
              </Button>
            )}
          </>
        )}
      </div>

      {/* Canvas */}
      <div
        className="relative flex-1 min-h-0 overflow-hidden"
        onClick={handleCanvasClick}
      >
        {isLoading && (
          <div className="absolute inset-0 flex items-center justify-center bg-workspace/80 z-50">
            <p className="text-xs text-muted-foreground">Loading...</p>
          </div>
        )}

        {(!layout || layout.buttons.length === 0) && !isLoading && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-foreground-subtle">
            <LayoutGrid className="h-10 w-10 mb-3 opacity-30" />
            <p className="text-xs">
              {isEditMode
                ? t('codeWindow.emptyEdit', {
                    defaultValue:
                      'Click "Add" to create your first code button',
                  })
                : t('codeWindow.emptyUse', {
                    defaultValue: 'Switch to Edit mode to create buttons',
                  })}
            </p>
          </div>
        )}

        <div
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={handleCanvasPointerMove}
          onPointerUp={handleCanvasPointerUp}
          className={embedded ? 'relative w-[85%]' : 'absolute inset-0'}
          style={embedded ? { aspectRatio: '700 / 518' } : undefined}
        >
          {layout?.buttons.map(button => (
            <CodeButton
              key={button.id}
              button={button}
              isRecording={pendingButtonId === button.id}
              onToggle={handleToggleButton}
            />
          ))}

          {/* Marquee Selection Box Overlay */}
          {marquee && marquee.active && (
            <div
              className="absolute border border-blue-500 bg-blue-500/20 pointer-events-none z-50 rounded"
              style={{
                left: `${Math.min(marquee.startX, marquee.currentX)}px`,
                top: `${Math.min(marquee.startY, marquee.currentY)}px`,
                width: `${Math.abs(marquee.startX - marquee.currentX)}px`,
                height: `${Math.abs(marquee.startY - marquee.currentY)}px`,
              }}
            />
          )}
        </div>

        {/* Properties panel overlay (edit mode only) */}
        {isEditMode && <ButtonPropertiesPanel />}
      </div>
    </div>
  )
}
