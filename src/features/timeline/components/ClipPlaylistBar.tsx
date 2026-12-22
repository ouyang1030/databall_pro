import { ChevronLeft, ChevronRight, ListVideo, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import type { ClipPlaylistSource } from '../stores/clipPlaylistStore'
import { sourceName } from '../utils/filterText'
import { trackGroupLabel } from '../utils/groupAnnotations'
import { matrixColumnName } from '../utils/qualifierMatrix'

interface ClipPlaylistBarProps {
  source: ClipPlaylistSource
  index: number
  count: number
  onPrevious: () => void
  onNext: () => void
  onClose: () => void
}

/**
 * The list of clips a matrix number plays: its name (`Build up · Outcome:
 * Won`), where it is, and previous, next and close. Shown in the main
 * window's Timeline and in the Matrix window.
 */
export function ClipPlaylistBar({
  source,
  index,
  count,
  onPrevious,
  onNext,
  onClose,
}: ClipPlaylistBarProps) {
  const { t } = useTranslation()
  const all = t('matrix.all')
  const row =
    source.row &&
    ('key' in source.row
      ? trackGroupLabel(source.row.label, t)
      : sourceName(source.row.source, t))
  const column = source.column ? matrixColumnName(source.column) : null
  const name =
    row === null && column === null ? all : `${row ?? all} · ${column ?? all}`
  // The list's own buttons must not reach the global shortcuts.
  const stopActivationKeys = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
  }
  return (
    <div
      role="group"
      aria-label={t('playlist.label')}
      className="flex min-w-0 items-center gap-0.5 rounded-md bg-primary/10 ps-1.5 text-primary"
    >
      <ListVideo className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span
        className="min-w-0 truncate ps-1 text-[11px] font-medium"
        title={name}
      >
        {name}
      </span>
      <span className="shrink-0 px-1 text-[11px] tabular-nums">
        {index + 1} / {count}
      </span>
      <Button
        variant="ghost"
        size="icon"
        className="h-5 w-5 shrink-0"
        aria-label={t('playlist.previous')}
        title={t('playlist.previous')}
        onClick={onPrevious}
        onKeyDown={stopActivationKeys}
      >
        <ChevronLeft className="h-3 w-3 rtl:rotate-180" aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="h-5 w-5 shrink-0"
        aria-label={t('playlist.next')}
        title={t('playlist.next')}
        onClick={onNext}
        onKeyDown={stopActivationKeys}
      >
        <ChevronRight className="h-3 w-3 rtl:rotate-180" aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="h-5 w-5 shrink-0"
        aria-label={t('playlist.close')}
        title={t('playlist.close')}
        onClick={onClose}
        onKeyDown={stopActivationKeys}
      >
        <X className="h-3 w-3" aria-hidden="true" />
      </Button>
    </div>
  )
}
