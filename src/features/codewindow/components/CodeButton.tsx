import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { CodeButton as CodeButtonType } from '@/lib/bindings'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { getContrastColor } from '@/lib/color-contrast'
import {
  buttonQualifier,
  isQualifierButton,
  qualifierLabel,
  sameQualifier,
} from '@/features/annotation/utils/qualifiers'
import {
  buttonTeam,
  isTeamButton,
  TEAM_COLORS,
} from '@/features/annotation/utils/annotationTeam'
import { isTagButton } from '@/features/annotation/utils/annotationTag'

interface CodeButtonProps {
  button: CodeButtonType
  isRecording: boolean
  onToggle: (id: string) => void
}

export function CodeButton({ button, isRecording, onToggle }: CodeButtonProps) {
  const { t } = useTranslation()
  const isDraft = useAnnotationRetagStore(
    state => state.session?.draftButtonId === button.id
  )
  const isEditMode = useCodeWindowStore(state => state.isEditMode)
  // A qualifier button is lit while the annotation it would act on has its
  // qualifier, so a second press visibly removes it.
  const hasQualifier = useCodeWindowStore(
    state =>
      isQualifierButton(button) &&
      !!state.targetQualifiers?.some(q =>
        sameQualifier(q, buttonQualifier(button))
      )
  )
  // A team button is lit while that annotation has its team.
  const hasTeam = useCodeWindowStore(
    state => isTeamButton(button) && state.targetTeam === buttonTeam(button)
  )
  const duplicateShortcuts = useCodeWindowStore(
    state => state.duplicateShortcuts
  )
  // Another button claims the same key, so at most one of them ever fires.
  // Marked in both modes: in use mode this is why the key does nothing.
  const hasShortcutConflict =
    !!button.shortcut &&
    duplicateShortcuts.includes(button.shortcut.toLowerCase())
  const selectedButtonIds = useCodeWindowStore(
    state => state.selectedButtonIds || []
  )
  const isSelected = selectedButtonIds.includes(button.id)

  const dragRef = useRef<{
    startX: number
    startY: number
    originalPositions: Record<string, { x: number; y: number }>
  } | null>(null)

  const resizeRef = useRef<{
    startX: number
    startY: number
    origWidth: number
    origHeight: number
    direction: 'right' | 'bottom' | 'bottom-right'
  } | null>(null)

  const canvasRef = useRef<HTMLElement | null>(null)

  const handlePointerDown = (e: React.PointerEvent) => {
    if (!isEditMode) return

    // If we clicked on a resize handle, let that handle it
    if ((e.target as HTMLElement).closest('.resize-handle')) {
      return
    }

    e.preventDefault()
    e.stopPropagation()

    const { selectedButtonIds, setSelectedButtonIds, layout } =
      useCodeWindowStore.getState()
    const isModifier = e.ctrlKey || e.metaKey || e.shiftKey
    let nextSelection = [...selectedButtonIds]

    if (isModifier) {
      if (selectedButtonIds.includes(button.id)) {
        nextSelection = nextSelection.filter(id => id !== button.id)
      } else {
        nextSelection.push(button.id)
      }
      setSelectedButtonIds(nextSelection)
    } else {
      if (!selectedButtonIds.includes(button.id)) {
        setSelectedButtonIds([button.id])
        nextSelection = [button.id]
      }
    }

    const canvas = (e.currentTarget as HTMLElement).parentElement
    if (!canvas) return
    canvasRef.current = canvas

    // Capture starting coordinates and original positions of all selected buttons
    const positions: Record<string, { x: number; y: number }> = {}
    if (layout) {
      for (const b of layout.buttons) {
        if (nextSelection.includes(b.id)) {
          positions[b.id] = { x: b.x, y: b.y }
        }
      }
    }

    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      originalPositions: positions,
    }

    // One drag is one undo step, however many moves it writes. A press that
    // only selects commits nothing, because the layout never changes.
    useCodeWindowStore.getState().beginGesture()

    const target = e.currentTarget as HTMLElement
    target.setPointerCapture(e.pointerId)
  }

  /** Undo pressed mid-drag closes the open gesture. Without reopening it,
   *  every remaining pointer move would record its own history entry and
   *  flood the stack. */
  const keepGestureOpen = () => {
    const store = useCodeWindowStore.getState()
    if (!store.gestureSnapshot) store.beginGesture()
  }

  const handlePointerMove = (e: React.PointerEvent) => {
    if (resizeRef.current && canvasRef.current) {
      keepGestureOpen()
      e.stopPropagation()
      const canvas = canvasRef.current
      const rect = canvas.getBoundingClientRect()
      const dx = ((e.clientX - resizeRef.current.startX) / rect.width) * 100
      const dy = ((e.clientY - resizeRef.current.startY) / rect.height) * 100

      const updates: Partial<CodeButtonType> = {}
      if (
        resizeRef.current.direction === 'right' ||
        resizeRef.current.direction === 'bottom-right'
      ) {
        updates.width = Math.max(
          5,
          Math.min(100 - button.x, resizeRef.current.origWidth + dx)
        )
      }
      if (
        resizeRef.current.direction === 'bottom' ||
        resizeRef.current.direction === 'bottom-right'
      ) {
        updates.height = Math.max(
          3,
          Math.min(100 - button.y, resizeRef.current.origHeight + dy)
        )
      }

      useCodeWindowStore.getState().updateButton(button.id, updates)
      return
    }

    if (!dragRef.current || !canvasRef.current) return
    keepGestureOpen()

    const canvas = canvasRef.current
    const rect = canvas.getBoundingClientRect()
    const dx = ((e.clientX - dragRef.current.startX) / rect.width) * 100
    const dy = ((e.clientY - dragRef.current.startY) / rect.height) * 100

    const { originalPositions } = dragRef.current
    const layout = useCodeWindowStore.getState().layout
    if (!layout) return

    for (const b of layout.buttons) {
      const orig = originalPositions[b.id]
      if (orig) {
        const newX = Math.max(0, Math.min(100 - b.width, orig.x + dx))
        const newY = Math.max(0, Math.min(100 - b.height, orig.y + dy))
        useCodeWindowStore.getState().updateButton(b.id, { x: newX, y: newY })
      }
    }
  }

  const handlePointerUp = () => {
    useCodeWindowStore.getState().commitGesture()
    dragRef.current = null
    resizeRef.current = null
    canvasRef.current = null
  }

  const handleResizeStart = (
    e: React.PointerEvent,
    direction: 'right' | 'bottom' | 'bottom-right'
  ) => {
    e.preventDefault()
    e.stopPropagation()

    const canvas = (e.currentTarget as HTMLElement).parentElement?.parentElement
    if (!canvas) return
    canvasRef.current = canvas

    resizeRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origWidth: button.width,
      origHeight: button.height,
      direction,
    }

    useCodeWindowStore.getState().beginGesture()

    const target = e.currentTarget as HTMLElement
    target.setPointerCapture(e.pointerId)
  }

  const isText = button.buttonType === 'text'
  const isQualifier = isQualifierButton(button)
  const isTeam = isTeamButton(button)
  // Lit like a qualifier button: the target has what the button adds.
  const isActive = hasQualifier || hasTeam
  // A tag button's fixed team, marked in a corner.
  const fixedTeam = isTagButton(button) ? (button.team ?? null) : null

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (isEditMode) {
      const isModifier = e.ctrlKey || e.metaKey || e.shiftKey
      if (!isModifier) {
        useCodeWindowStore.getState().selectButton(button.id)
      }
    } else {
      if (isText) return
      onToggle(button.id)
    }
  }

  return (
    <button
      aria-pressed={isDraft || isRecording || isActive}
      data-qualifier-active={hasQualifier || undefined}
      data-team-active={hasTeam || undefined}
      data-retag-draft={isDraft || undefined}
      onClick={handleClick}
      onKeyDown={e => {
        if (
          e.key === 'Enter' &&
          (e.repeat ||
            e.nativeEvent.isComposing ||
            e.ctrlKey ||
            e.metaKey ||
            e.altKey ||
            e.shiftKey)
        )
          e.preventDefault()
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      className={`absolute flex items-center justify-center text-xs font-semibold shadow-md select-none overflow-hidden transition-shadow ${
        isText
          ? 'rounded-none tracking-wide font-bold'
          : isQualifier || isTeam
            ? 'rounded-full border border-dashed border-white/40'
            : 'rounded-md'
      } ${
        isEditMode
          ? `cursor-move ${isSelected ? 'ring-2 ring-amber-400 shadow-lg z-10' : ''}`
          : isText
            ? 'cursor-default opacity-95'
            : `cursor-pointer hover:brightness-110 active:scale-[0.97] ${isSelected ? 'ring-2 ring-white' : ''}`
      } ${isDraft ? 'outline outline-2 outline-cyan-300 outline-offset-2' : ''} ${isRecording && !isDraft ? 'animate-pulse ring-2 ring-red-500' : ''} ${isActive && !isEditMode ? 'ring-2 ring-white border-solid brightness-110' : ''}`}
      style={{
        left: `${button.x}%`,
        top: `${button.y}%`,
        width: `${button.width}%`,
        height: `${button.height}%`,
        backgroundColor: button.color,
        color: getContrastColor(button.color),
        zIndex: button.zIndex,
      }}
      title={
        isRecording
          ? t('codeWindow.recording')
          : hasShortcutConflict
            ? t('codeWindow.shortcutConflictShort', {
                key: button.shortcut?.toUpperCase() ?? '',
                defaultValue:
                  '{{key}} is assigned to more than one button — only one of them fires',
              })
            : isQualifier
              ? qualifierLabel(buttonQualifier(button))
              : fixedTeam
                ? `${button.label} · ${t(`annotation.team.${fixedTeam}`)}`
                : button.label
      }
    >
      {isQualifier && buttonQualifier(button).group ? (
        <span className="truncate px-1">
          <span className="opacity-70 font-normal">
            {buttonQualifier(button).group}:{' '}
          </span>
          {button.label}
        </span>
      ) : isTeam ? (
        <span className="flex min-w-0 items-center gap-1 px-1">
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-full ring-1 ring-white/70"
            style={{ backgroundColor: TEAM_COLORS[buttonTeam(button)] }}
          />
          <span className="truncate">{button.label}</span>
        </span>
      ) : (
        <span className="truncate px-1">{button.label}</span>
      )}
      {fixedTeam && (
        <span
          data-team-mark={fixedTeam}
          aria-hidden
          className="absolute top-0.5 start-0.5 size-2 rounded-full ring-1 ring-white/70"
          style={{ backgroundColor: TEAM_COLORS[fixedTeam] }}
        />
      )}
      {button.shortcut && !isText && (
        <span
          className={`absolute bottom-0.5 right-1 text-[9px] ${
            hasShortcutConflict
              ? 'bg-red-600 text-white rounded px-1 font-bold'
              : 'opacity-60'
          }`}
        >
          {button.shortcut.toUpperCase()}
        </span>
      )}

      {isEditMode && isSelected && (
        <>
          <div
            onPointerDown={e => handleResizeStart(e, 'right')}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            className="resize-handle absolute top-0 right-0 w-1.5 h-full cursor-ew-resize hover:bg-amber-400/50 transition-colors z-20"
            onClick={e => e.stopPropagation()}
            title={t('codeWindow.resizeWidth')}
          />
          <div
            onPointerDown={e => handleResizeStart(e, 'bottom')}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            className="resize-handle absolute bottom-0 left-0 h-1.5 w-full cursor-ns-resize hover:bg-amber-400/50 transition-colors z-20"
            onClick={e => e.stopPropagation()}
            title={t('codeWindow.resizeHeight')}
          />
          <div
            onPointerDown={e => handleResizeStart(e, 'bottom-right')}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            className="resize-handle absolute bottom-0 right-0 w-3 h-3 cursor-nwse-resize hover:bg-amber-400/80 transition-colors z-30 flex items-end justify-end p-[1px]"
            onClick={e => e.stopPropagation()}
            title={t('codeWindow.resizeSize')}
          >
            <svg
              className="w-1.5 h-1.5 text-foreground/70"
              viewBox="0 0 6 6"
              fill="none"
              stroke="currentColor"
              strokeWidth="1"
              strokeLinecap="round"
            >
              <line x1="6" y1="0" x2="0" y2="6" />
              <line x1="6" y1="3" x2="3" y2="6" />
            </svg>
          </div>
        </>
      )}
    </button>
  )
}
