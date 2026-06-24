import { useTranslation } from 'react-i18next'
import {
  AlertCircle,
  Bookmark,
  Folder,
  FolderOpen,
  FolderX,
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
}

/**
 * Left-side clip browser, Focus Catapult-inspired:
 *   ┌── Title ────────────── [3] ┐
 *   │ [📂  ↻]                   │  ← thin top toolbar
 *   ├──────────────────────────┤
 *   │ ▸ ◧ Clip name           ⚑│  ← selected row
 *   │   ◧ Other clip          ⚑│
 *   │   ◧ Another clip        ⚑│
 *   └──────────────────────────┘
 *
 * Replaces the old fullscreen grid view: clips stay visible while the user
 * edits, switching is one click, no Back button needed.
 */
export function ClipsList({
  clips,
  selectedPath,
  onSelect,
  loading,
  loadError,
  projectDir,
  onRefresh,
}: ClipsListProps) {
  const { t } = useTranslation()

  return (
    <aside
      className="flex h-full w-full flex-col bg-zinc-950/95 text-zinc-200"
      aria-label="Clips list"
    >
      {/* Single-row header: tool icons on the left, clip count on the right.
          Row height matches a clip row (py-1.5 + h-3.5 icons ≈ ~28 px) so the
          whole left column has a uniform rhythm. */}
      <header className="flex h-9 items-center justify-between gap-1 border-b border-zinc-800 px-2">
        <div className="flex items-center gap-0.5">
          <HeaderIconButton
            icon={FolderOpen}
            title={t('telestration.list.openFolder')}
            disabled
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
          <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-zinc-400">
            {clips.length}
          </span>
        ) : null}
      </header>

      <div className="flex-1 overflow-y-auto">
        {!projectDir ? (
          <ListEmpty
            icon={<FolderX className="h-8 w-8 text-zinc-700" />}
            text={t('telestration.noProject')}
          />
        ) : loadError ? (
          <ListEmpty
            icon={<AlertCircle className="h-8 w-8 text-red-700" />}
            text={`${t('telestration.failedToLoad')} ${loadError}`}
          />
        ) : loading ? (
          <ListEmpty
            icon={<PenTool className="h-8 w-8 animate-pulse text-zinc-700" />}
            text=""
          />
        ) : clips.length === 0 ? (
          <ListEmpty
            icon={<PenTool className="h-8 w-8 text-zinc-700" />}
            text={t('telestration.noClips')}
          />
        ) : (
          <ul className="space-y-0.5 px-1.5 py-1.5">
            {clips.map(clip => (
              <li key={clip.path}>
                <ClipRow
                  clip={clip}
                  selected={clip.path === selectedPath}
                  onClick={() => onSelect(clip)}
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
  onClick: () => void
}

function ClipRow({ clip, selected, onClick }: ClipRowProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      title={clip.name}
      className={cn(
        'group flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs transition-colors',
        selected
          ? 'bg-sky-500/15 text-sky-100 shadow-[inset_0_0_0_1px_rgba(56,189,248,0.25)]'
          : 'text-zinc-300 hover:bg-zinc-900/70 hover:text-zinc-100'
      )}
    >
      <span
        aria-hidden
        className={cn(
          'h-4 w-0.5 shrink-0 rounded-sm transition-colors',
          selected ? 'bg-sky-400' : 'bg-zinc-700 group-hover:bg-zinc-500'
        )}
      />
      <Folder
        className={cn(
          'h-3.5 w-3.5 shrink-0 transition-colors',
          selected ? 'text-sky-300' : 'text-zinc-500 group-hover:text-zinc-300'
        )}
      />
      <span className="truncate">{stripExtension(clip.name)}</span>
      <Bookmark
        aria-hidden
        className={cn(
          'ml-auto h-3 w-3 shrink-0 transition-colors',
          selected ? 'text-sky-400' : 'text-zinc-700'
        )}
      />
    </button>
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
        'text-zinc-500 hover:bg-zinc-900 hover:text-zinc-100',
        'disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-zinc-600'
      )}
    >
      <Icon className={cn('h-3.5 w-3.5', spinning && 'animate-spin')} />
    </button>
  )
}

function ListEmpty({ icon, text }: { icon: ReactNode; text: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-4 py-8 text-center text-[11px] text-zinc-500 select-none">
      {icon}
      {text ? <p>{text}</p> : null}
    </div>
  )
}

function stripExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}
