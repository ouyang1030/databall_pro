import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { TeamNames } from '@/features/annotation/utils/annotationTeam'
import { filterParts } from '../utils/filterText'
import {
  filterCount,
  NO_FILTER,
  type TimelineFilter,
} from '../utils/timelineFilter'

const stopActivationKeys = (e: React.KeyboardEvent) => {
  if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
}

/** The line above the rows naming what filters them, each part removable. */
export function TimelineFilterBar({
  filter,
  teams,
  onChange,
}: {
  filter: TimelineFilter
  teams: TeamNames | null
  onChange: (filter: TimelineFilter) => void
}) {
  const { t } = useTranslation()
  if (filterCount(filter) === 0) return null

  return (
    <div
      role="group"
      aria-label={t('timeline.filter.filtered')}
      className="flex h-6 shrink-0 items-center gap-1 border-b border-border bg-panel px-2 text-[10px] text-muted-foreground"
    >
      <span className="shrink-0">{t('timeline.filter.filtered')}</span>
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
        {filterParts(filter, t, teams ?? undefined).map(part => (
          <span
            key={part.key}
            className="inline-flex shrink-0 items-center gap-0.5 rounded bg-primary/15 ps-1.5 text-foreground"
          >
            <span className="max-w-60 truncate" title={part.text}>
              {part.text}
            </span>
            <button
              type="button"
              className="rounded p-0.5 text-muted-foreground hover:text-foreground"
              aria-label={t('timeline.filter.remove', { name: part.text })}
              onClick={() => onChange(part.without)}
              onKeyDown={stopActivationKeys}
            >
              <X className="h-2.5 w-2.5" aria-hidden="true" />
            </button>
          </span>
        ))}
      </div>
      <button
        type="button"
        className="shrink-0 hover:text-foreground hover:underline"
        onClick={() => onChange(NO_FILTER)}
        onKeyDown={stopActivationKeys}
      >
        {t('timeline.filter.clearAll')}
      </button>
    </div>
  )
}
