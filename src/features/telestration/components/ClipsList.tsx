import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertCircle,
  Bookmark,
  Folder,
  FolderOpen,
  FolderX,
  GripVertical,
  PenTool,
  RefreshCw,
} from 'lucide-react'
import type { ReactNode } from 'react'

import { cn } from '@/lib/utils'

export interface ClipsListItem {
  path: string
  name: string
}

export interface ClipsListProps {
  clips: readonly ClipsListItem[]
  selectedPath: string | null
  onSelect: (clip: ClipsListItem) => void
  loading: boolean
  loadError: string | null
  projectDir: string | null
  onRefresh?: () => void
  onOpenFolder?: () => void
  /** Paths the user has bookmarked (independent of row selection). */
  bookmarkedPaths: ReadonlySet<string>
  /** Toggle a clip's bookmark state. */
  onToggleBookmark: (path: string) => void
  /** Callback when drag-and-drop reorders clips. */
  onReorder?: (reordered: ClipsListItem[]) => void
}

/**
 * Left-side clip browser, Focus Catapult-inspired:
 *   ┌── Title ───────────────[3]─┐
 *   │ [📂  ↻]                     │  ← thin top toolbar
 *   ├─────────────────────────────┤
 *   │ ≡ ◧ Clip name              ⚑│  ← selected row (drag handle left)
 *   │ ≡ ◧ Other clip             ⚑│
 *   │ ≡ ◧ Another clip           ⚑│
 *   └─────────────────────────────┘
 *
 * Features:
 * - Drag rows by the grip handle to reorder
 * - Click the bookmark icon independently to mark clips for batch export
 */
export function ClipsList({
  clips,
  selectedPath,
  onSelect,
  loading,
  loadError,
  projectDir,
  onRefresh,
  onOpenFolder,
  bookmarkedPaths,
  onToggleBookmark,
  onReorder,
}: ClipsListProps) {
  const { t } = useTranslation()

  // ── Drag-and-drop state ────────────────────────────────────────────────
  const [dragIdx, setDragIdx] = useState<number | null>(null)
  const [overIdx, setOverIdx] = useState<number | null>(null)
  const dragIdxRef = useRef<number | null>(null)

  const handleDragStart = (idx: number, e: React.DragEvent) => {
    dragIdxRef.current = idx
    setDragIdx(idx)
    e.dataTransfer.effectAllowed = 'move'
    // WebKit (Tauri/macOS) requires setData to be called during dragStart,
    // otherwise the drag operation is cancelled immediately by the OS webview.
    e.dataTransfer.setData('text/plain', String(idx))
  }

  const handleDragEnter = (idx: number, e: React.DragEvent) => {
    e.preventDefault()
    if (dragIdxRef.current !== null && dragIdxRef.current !== idx) {
      setOverIdx(idx)
    }
  }

  const handleDragOver = (idx: number, e: React.DragEvent) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    if (
      dragIdxRef.current !== null &&
      dragIdxRef.current !== idx &&
      overIdx !== idx
    ) {
      setOverIdx(idx)
    }
  }

  const handleDrop = (idx: number, e: React.DragEvent) => {
    e.preventDefault()
    const dataIdx = e.dataTransfer.getData('text/plain')
    const fromIdx = dataIdx !== '' ? parseInt(dataIdx, 10) : dragIdxRef.current

    if (fromIdx === null || isNaN(fromIdx) || fromIdx === idx || !onReorder) {
      setDragIdx(null)
      setOverIdx(null)
      dragIdxRef.current = null
      return
    }

    const reordered = [...clips]
    const [moved] = reordered.splice(fromIdx, 1)
    if (moved) {
      reordered.splice(idx, 0, moved)
      onReorder(reordered)
    }

    setDragIdx(null)
    setOverIdx(null)
    dragIdxRef.current = null
  }

  const handleDragEnd = () => {
    setDragIdx(null)
    setOverIdx(null)
    dragIdxRef.current = null
  }

  return (
    <aside
      className="flex h-full w-full flex-col bg-workspace/95 text-foreground"
      aria-label={t('telestration.list.ariaLabel')}
    >
      {/* Single-row header: tool icons on the left, clip count on the right.
          Row height matches a clip row (py-1.5 + h-3.5 icons ≈ ~28 px) so the
          whole left column has a uniform rhythm. */}
      <header className="flex h-9 items-center justify-between gap-1 border-b border-border px-2">
        <div className="flex items-center gap-0.5">
          <HeaderIconButton
            icon={FolderOpen}
            title={t('telestration.list.openFolder')}
            onClick={onOpenFolder}
            disabled={!onOpenFolder || loading}
          />
          {onRefresh ? (
            <HeaderIconButton
              icon={RefreshCw}
              title={t('telestration.list.refresh')}
              onClick={onRefresh}
              disabled={!projectDir || loading}
              spinning={loading}
            />
          ) : null}
        </div>
        {clips.length > 0 ? (
          <span className="rounded bg-panel-raised px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
            {clips.length}
          </span>
        ) : null}
      </header>

      <div className="flex-1 overflow-y-auto">
        {!projectDir ? (
          <ListEmpty
            icon={<FolderX className="h-8 w-8 text-foreground-subtle" />}
            text={t('telestration.noProject')}
            action={
              onOpenFolder ? (
                <button
                  type="button"
                  onClick={onOpenFolder}
                  className="mt-1 rounded bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-sky-500"
                >
                  {t('telestration.list.openFolder')}
                </button>
              ) : undefined
            }
          />
        ) : loadError ? (
          <ListEmpty
            icon={<AlertCircle className="h-8 w-8 text-red-700" />}
            text={`${t('telestration.failedToLoad')} ${loadError}`}
          />
        ) : loading ? (
          <ListEmpty
            icon={
              <PenTool className="h-8 w-8 animate-pulse text-foreground-subtle" />
            }
            text=""
          />
        ) : clips.length === 0 ? (
          <ListEmpty
            icon={<PenTool className="h-8 w-8 text-foreground-subtle" />}
            text={t('telestration.noClips')}
          />
        ) : (
          <ul className="space-y-0.5 px-1.5 py-1.5 select-none">
            {clips.map((clip, idx) => (
              <li
                key={clip.path}
                draggable={!!onReorder}
                onDragStart={e => handleDragStart(idx, e)}
                onDragEnter={e => handleDragEnter(idx, e)}
                onDragOver={e => handleDragOver(idx, e)}
                onDrop={e => handleDrop(idx, e)}
                onDragEnd={handleDragEnd}
                className={cn(
                  'select-none transition-transform',
                  dragIdx !== null &&
                    overIdx === idx &&
                    dragIdx !== idx &&
                    (dragIdx < idx
                      ? 'border-b-2 border-sky-400'
                      : 'border-t-2 border-sky-400')
                )}
              >
                <ClipRow
                  clip={clip}
                  selected={clip.path === selectedPath}
                  bookmarked={bookmarkedPaths.has(clip.path)}
                  isDragging={dragIdx === idx}
                  draggable={!!onReorder}
                  onClick={() => onSelect(clip)}
                  onBookmarkClick={e => {
                    e.stopPropagation()
                    onToggleBookmark(clip.path)
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  )
}

interface ClipRowProps {
  clip: ClipsListItem
  selected: boolean
  bookmarked: boolean
  isDragging: boolean
  draggable: boolean
  onClick: () => void
  onBookmarkClick: (e: React.MouseEvent) => void
}

function ClipRow({
  clip,
  selected,
  bookmarked,
  isDragging,
  draggable,
  onClick,
  onBookmarkClick,
}: ClipRowProps) {
  const { t } = useTranslation()
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onClick()
        }
      }}
      aria-pressed={selected}
      title={clip.name}
      className={cn(
        'group flex w-full select-none items-center gap-2 rounded px-2 py-1.5 text-left text-xs transition-colors cursor-pointer',
        selected
          ? 'bg-sky-500/15 text-sky-100 shadow-[inset_0_0_0_1px_rgba(56,189,248,0.25)]'
          : 'text-foreground hover:bg-panel-hover/70 hover:text-foreground',
        isDragging && 'opacity-40'
      )}
    >
      {/* Drag handle — visible on hover or when dragging */}
      {draggable ? (
        <GripVertical
          aria-hidden
          className={cn(
            'h-3 w-3 shrink-0 cursor-grab transition-colors active:cursor-grabbing',
            selected
              ? 'text-sky-400/60'
              : 'text-foreground-subtle/40 group-hover:text-foreground-subtle'
          )}
        />
      ) : (
        <span
          aria-hidden
          className={cn(
            'h-4 w-0.5 shrink-0 rounded-sm transition-colors',
            selected
              ? 'bg-sky-400'
              : 'bg-panel-active group-hover:bg-panel-hover'
          )}
        />
      )}
      <Folder
        className={cn(
          'h-3.5 w-3.5 shrink-0 transition-colors',
          selected
            ? 'text-sky-300'
            : 'text-foreground-subtle group-hover:text-foreground'
        )}
      />
      <span className="truncate">{stripExtension(clip.name)}</span>
      {/* Bookmark icon — independent of row selection */}
      <button
        type="button"
        aria-label={t('telestration.list.bookmark')}
        onClick={onBookmarkClick}
        className={cn(
          'ml-auto inline-flex shrink-0 items-center justify-center rounded p-0.5 transition-colors',
          bookmarked
            ? 'text-sky-400 hover:text-sky-300'
            : 'text-foreground-subtle/40 hover:text-foreground-subtle'
        )}
      >
        <Bookmark
          aria-hidden
          className="h-3 w-3"
          fill={bookmarked ? 'currentColor' : 'none'}
        />
      </button>
    </div>
  )
}

interface HeaderIconButtonProps {
  icon: typeof FolderOpen
  title: string
  onClick?: () => void
  disabled?: boolean
  spinning?: boolean
}

function HeaderIconButton({
  icon: Icon,
  title,
  onClick,
  disabled,
  spinning,
}: HeaderIconButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      className={cn(
        'inline-flex h-6 w-6 items-center justify-center rounded transition-colors',
        'text-foreground-subtle hover:bg-panel-hover hover:text-foreground',
        'disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-foreground-subtle'
      )}
    >
      <Icon className={cn('h-3.5 w-3.5', spinning && 'animate-spin')} />
    </button>
  )
}

function ListEmpty({
  icon,
  text,
  action,
}: {
  icon: ReactNode
  text: string
  action?: ReactNode
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-4 py-8 text-center text-[11px] text-foreground-subtle select-none">
      {icon}
      {text ? <p>{text}</p> : null}
      {action}
    </div>
  )
}

function stripExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}
