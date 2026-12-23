import {
  useCodeWindowMirror,
  requestCodeWindow,
} from '../hooks/useCodeWindowMirror'
import { triggerButton } from '../utils/triggerCodeButton'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { useCodeWindowBridgeStore } from '@/shared/stores/codeWindowBridgeStore'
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
import {
  layoutOwnsArrowKeys,
  useCodeWindowStore,
} from '@/shared/stores/codeWindowStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { CodeButton } from './CodeButton'
import { ButtonPropertiesPanel } from './ButtonPropertiesPanel'
import { logger } from '@/lib/logger'
import { toast } from 'sonner'
import {
  onPlaybackSync,
  emitLayoutChanged,
  emitTogglePlayback,
  emitStepFrame,
  emitEmbedCodeWindow,
} from '@/lib/cross-window-sync'
import { openCodeWindow } from '@/lib/code-window'
import { useAsyncListener } from '@/hooks/useAsyncListener'
import { DEFAULT_CODE_WINDOW_LAYOUT } from '../defaultLayout'
import { TACTICAL_PHASES_LAYOUT } from '../tacticalPhasesLayout'
import {
  buildFifaLayout,
  fifaMatchPlayers,
  isFifaLayout,
  type FifaMatchPlayers,
} from '../fifaLayouts'
import { FIFA_CODER_ID } from '@/features/annotation/utils/fifaRows'
import { isButtonShown } from '../utils/linkedQualifiers'
import { commands } from '@/lib/tauri-bindings'
import type { Annotation, CodeWindowLayout, FifaRowKind } from '@/lib/bindings'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

interface CodeWindowPanelProps {
  embedded?: boolean
}

/** Arrow-key nudge in Edit mode, in canvas percent. Shift takes the big step. */
const NUDGE_STEP = 0.25
const NUDGE_STEP_LARGE = 1
const NUDGE_DIRECTIONS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
}

export function CodeWindowPanel({
  embedded = false,
}: CodeWindowPanelProps = {}) {
  useCodeWindowMirror(embedded)
  const { t } = useTranslation()
  const retagSession = useAnnotationRetagStore(state => state.session)
  const bridgeReady = useCodeWindowBridgeStore(state => state.ready)
  const currentProject = useProjectStore(state => state.currentProject)
  const layout = useCodeWindowStore(state => state.layout)
  const targetCodes = useCodeWindowStore(state => state.targetCodes)
  const isEditMode = useCodeWindowStore(state => state.isEditMode)
  const pendingButtonId = useCodeWindowStore(state => state.pendingButtonId)
  const isLoading = useCodeWindowStore(state => state.isLoading)
  const isDirty = useCodeWindowStore(state => state.isDirty)
  const selectedButtonIds = useCodeWindowStore(
    state => state.selectedButtonIds || []
  )
  const [isPinned, setIsPinned] = useState(false)
  /** The layout that could not be saved. An edit makes a new one, which is
   *  tried again. */
  const [failedLayout, setFailedLayout] = useState<CodeWindowLayout | null>(
    null
  )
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
  // Read on menu open: the independent window has no annotations or dataset.
  const [fifaAnnotations, setFifaAnnotations] = useState<Annotation[]>([])
  const [matchPlayers, setMatchPlayers] = useState<FifaMatchPlayers | null>(
    null
  )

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
        await openCodeWindow()
      } else {
        await emitEmbedCodeWindow(true)
        await getCurrentWindow().close()
      }
    } catch (err) {
      logger.error('Failed to toggle embed', { error: err })
    }
  }

  // Listen for playback sync from main window (currentFrame) — standalone only
  useAsyncListener(
    onPlaybackSync,
    ({ currentFrame, isPlaying }) => {
      const store = usePlaybackStore.getState()
      if (store.currentFrame !== currentFrame)
        store.setCurrentFrame(currentFrame)
      if (store.isPlaying !== isPlaying) store.setPlaying(isPlaying)
    },
    { enabled: !embedded, label: 'playback sync' }
  )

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
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable) ||
        useUIStore.getState().commandPaletteOpen ||
        document.querySelector(
          '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
        )
      )
        return

      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
      if (
        useAnnotationRetagStore.getState().session &&
        (e.key === 'Enter' || e.key === 'Escape')
      ) {
        if (e.key === 'Enter' && e.shiftKey) return
        e.preventDefault()
        if (!e.repeat)
          requestCodeWindow({
            kind: e.key === 'Enter' ? 'commit' : 'cancel',
          })
        return
      }
      const code = useCodeWindowStore.getState()
      const tagButton = code.shortcuts[e.key.toLowerCase()]
      if (!code.isEditMode && tagButton && tagButton.buttonType !== 'text') {
        e.preventDefault()
        if (!e.repeat)
          requestCodeWindow({ kind: 'tag', buttonId: tagButton.id })
        return
      }
      if (
        useAnnotationRetagStore.getState().session &&
        ['Delete', 'Backspace', '[', ']'].includes(e.key)
      )
        return
      if (e.key in NUDGE_DIRECTIONS && layoutOwnsArrowKeys()) return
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
        setFailedLayout(layout)
        // Unsaved edits are lost on close; the user must know.
        toast.error(t('codeWindow.saveFailed'), {
          // Every edit tries again; one message is enough.
          id: 'code-window-save',
          description: err instanceof Error ? err.message : String(err),
        })
      }
    }, 1000)
    return () => clearTimeout(timer)
  }, [isDirty, projectDir, layout, embedded, t])

  // Keyboard shortcuts in Edit Mode: Undo/Redo, Delete, Copy (Cmd+C),
  // Paste (Cmd+V)
  useEffect(() => {
    if (!isEditMode) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable) ||
        useUIStore.getState().commandPaletteOpen ||
        document.querySelector(
          '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
        )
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

      const nudge = NUDGE_DIRECTIONS[e.key]
      if (nudge && !isMod && !e.altKey && layoutOwnsArrowKeys()) {
        e.preventDefault()
        const step = e.shiftKey ? NUDGE_STEP_LARGE : NUDGE_STEP
        useCodeWindowStore
          .getState()
          .nudgeSelectedButtons(nudge[0] * step, nudge[1] * step, e.repeat)
        return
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

  const handleAddButton = (type: 'tag' | 'text' | 'qualifier' = 'tag') => {
    const isText = type === 'text'
    const isQualifier = type === 'qualifier'
    const newButton = {
      id: crypto.randomUUID(),
      label: isText
        ? 'Group Header'
        : isQualifier
          ? t('codeWindow.newQualifier', { defaultValue: 'New Qualifier' })
          : 'New Tag',
      color: isText ? '#3F51B5' : isQualifier ? '#607D8B' : '#4CAF50',
      x: 10 + Math.random() * 30,
      y: 10 + Math.random() * 30,
      width: isText ? 20 : isQualifier ? 16 : 18,
      height: isText ? 6 : isQualifier ? 6 : 8,
      // A qualifier button records nothing, so it has no category.
      category: isQualifier ? '' : 'Attacking',
      subcategory: null,
      parentId: null,
      shortcut: null,
      zIndex: 0,
      buttonType: type,
      ...(isQualifier ? { qualifierGroup: null } : {}),
    }
    useCodeWindowStore.getState().addButton(newButton)
  }

  /** A home and an away team button side by side, one undo step. */
  const handleAddTeamButtons = () => {
    const store = useCodeWindowStore.getState()
    const x = 10 + Math.random() * 30
    const y = 10 + Math.random() * 30
    store.beginGesture()
    for (const [index, team] of (['home', 'away'] as const).entries())
      store.addButton({
        id: crypto.randomUUID(),
        label: t(`annotation.team.${team}`),
        color: '#607D8B',
        x: x + index * 17,
        y,
        width: 16,
        height: 6,
        category: '',
        subcategory: null,
        parentId: null,
        shortcut: null,
        zIndex: 0,
        buttonType: 'team',
        team,
      })
    store.commitGesture()
  }

  /** The project's FIFA annotations and the match's players who appeared,
   *  with its goalkeepers. */
  const refreshFifaSources = async () => {
    const project = useProjectStore.getState().currentProject
    if (!project) return
    const [annotations, analysis, tracked, keepers] = await Promise.all([
      commands.getProjectAnnotations(project.projectDir, project.id),
      commands.loadActiveProviderAnalysisData(project.id),
      commands.loadTrackedPlayers(project.id),
      commands.loadTrackedGoalkeepers(project.id),
    ])
    if (annotations.status === 'error')
      logger.warn('FIFA annotations unavailable for templates', {
        error: annotations.error,
      })
    else
      setFifaAnnotations(
        annotations.data.filter(a => a.coderId === FIFA_CODER_ID)
      )
    for (const result of [analysis, tracked, keepers])
      if (result.status === 'error') {
        logger.warn('Match players unavailable for templates', {
          error: result.error,
        })
        setMatchPlayers(null)
        return
      }
    if (
      analysis.status === 'ok' &&
      tracked.status === 'ok' &&
      keepers.status === 'ok'
    )
      setMatchPlayers(
        fifaMatchPlayers(analysis.data, tracked.data, keepers.data)
      )
  }

  const fifaHeaders = () => ({
    events: t('codeWindow.fifa.eventHeader'),
    team: t('annotation.team.label'),
    home: t('annotation.team.home'),
    away: t('annotation.team.away'),
    ungrouped: t('qualifiers.ungrouped'),
  })

  /** A FIFA template from this project's FIFA annotations, else FIFA's own. */
  const fifaTemplate = (kind: FifaRowKind): CodeWindowLayout =>
    buildFifaLayout(kind, fifaAnnotations, fifaHeaders(), matchPlayers)

  const replaceLayout = async (target: CodeWindowLayout) => {
    if (!projectDir) return
    const store = useCodeWindowStore.getState()
    store.setLayout(target)
    try {
      await store.saveLayout(projectDir)
      emitLayoutChanged({ projectDir })
    } catch (error) {
      logger.error('Failed to save layout template', { error })
    }
  }

  /** Loads a FIFA template, keeping the user's layout as a backup. */
  const handleLoadFifaTemplate = async (kind: FifaRowKind) => {
    const template = fifaTemplate(kind)
    if (!projectDir) return
    const current = useCodeWindowStore.getState().layout
    if (current && !isFifaLayout(current)) {
      const kept = await commands.saveCodeWindowBackup(projectDir, current)
      if (kept.status === 'error') {
        toast.error(t('codeWindow.fifa.backupFailed'), {
          description: kept.error.message,
        })
        return
      }
    }
    await replaceLayout(template)
  }

  const handleRestoreOwnLayout = async () => {
    if (!projectDir) return
    const kept = await commands.loadCodeWindowBackup(projectDir)
    if (kept.status === 'error') {
      toast.error(kept.error.message)
      return
    }
    if (!kept.data) {
      toast.info(t('codeWindow.fifa.noBackup'))
      return
    }
    await replaceLayout(kept.data)
  }

  const handleLoadTemplate = async (type: 'default' | 'tactical') => {
    await replaceLayout(
      type === 'tactical' ? TACTICAL_PHASES_LAYOUT : DEFAULT_CODE_WINDOW_LAYOUT
    )
  }

  const handleToggleButton = (buttonId: string) => {
    if (embedded) void triggerButton(buttonId)
    else requestCodeWindow({ kind: 'tag', buttonId })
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
      {!embedded && !bridgeReady && (
        <div
          role="status"
          className="flex items-center gap-2 px-2 py-1 text-xs text-muted-foreground"
        >
          {t('timeline.retag.connecting')}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => requestCodeWindow({ kind: 'snapshot' })}
          >
            {t('timeline.retag.retry')}
          </Button>
        </div>
      )}
      {/* Toolbar */}
      <div className="flex items-center gap-1 px-2 py-1 bg-panel border-b border-border shrink-0">
        <Button
          variant="ghost"
          size="sm"
          disabled={retagSession?.phase === 'saving'}
          onClick={() => {
            if (embedded) {
              useAnnotationRetagStore.getState().cancel()
              useCodeWindowStore.getState().setEditMode(!isEditMode)
            } else requestCodeWindow({ kind: 'edit', isEditMode: !isEditMode })
          }}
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
                  onClick={() => handleAddButton('qualifier')}
                  className="text-xs cursor-pointer focus:bg-panel-hover"
                >
                  {t('codeWindow.addQualifierButton', {
                    defaultValue: 'Add Qualifier',
                  })}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={handleAddTeamButtons}
                  className="text-xs cursor-pointer focus:bg-panel-hover"
                >
                  {t('codeWindow.addTeamButtons')}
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
        {isDirty && layout !== failedLayout && (
          <span className="truncate text-[10px] text-foreground-subtle italic">
            {t('codeWindow.saving')}
          </span>
        )}
        {isEditMode && (
          <DropdownMenu
            onOpenChange={open => {
              if (open) void refreshFifaSources()
            }}
          >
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
              <DropdownMenuSeparator />
              {(['phase', 'event', 'player'] as const).map(kind => (
                <DropdownMenuItem
                  key={kind}
                  onClick={() => void handleLoadFifaTemplate(kind)}
                  className="focus:bg-panel-hover focus:text-foreground cursor-pointer"
                >
                  <span>{t(`codeWindow.fifa.${kind}Template`)}</span>
                </DropdownMenuItem>
              ))}
              {isFifaLayout(layout) && (
                <DropdownMenuItem
                  onClick={() => void handleRestoreOwnLayout()}
                  className="focus:bg-panel-hover focus:text-foreground cursor-pointer"
                >
                  <span>{t('codeWindow.fifa.restore')}</span>
                </DropdownMenuItem>
              )}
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
          {/* Linked qualifier buttons show for their codes: the target's in
              Use mode, the selected code buttons' in Edit mode. */}
          {layout?.buttons
            .filter(button =>
              isButtonShown(button, {
                isEditMode,
                targetCodes,
                selectedButtons: layout.buttons.filter(b =>
                  selectedButtonIds.includes(b.id)
                ),
              })
            )
            .map(button => (
              <CodeButton
                key={button.id}
                button={button}
                isRecording={pendingButtonId === button.id}
                onToggle={handleToggleButton}
              />
            ))}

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

        {isEditMode && <ButtonPropertiesPanel />}
      </div>
    </div>
  )
}
