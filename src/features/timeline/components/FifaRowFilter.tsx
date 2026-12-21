import { useTranslation } from 'react-i18next'
import { ListTree } from 'lucide-react'
import type { TimelineFifaFilter } from '@/shared/stores/uiStore'
import { cn } from '@/lib/utils'
import {
  ALL_TEAMS,
  FIFA_ROW_KINDS,
  type FifaRowFilterView,
} from '../utils/fifaRowFilter'
import type { TimelineGroupingMode } from '../utils/groupAnnotations'

interface FifaRowFilterProps {
  view: FifaRowFilterView
  onChange: (change: Partial<TimelineFifaFilter>) => void
  /** How the other coders' rows group; null when they cannot switch. */
  ownMode: TimelineGroupingMode | null
  onOwnModeChange: (mode: TimelineGroupingMode) => void
}

/**
 * The Timeline header's FIFA row filter: kind (segmented) and team, then the
 * switch that groups the other coders' rows by subcategory.
 */
export function FifaRowFilter({
  view,
  onChange,
  ownMode,
  onOwnModeChange,
}: FifaRowFilterProps) {
  const { t } = useTranslation()
  return (
    <div className="flex w-full min-w-0 items-center gap-1.5">
      <div
        role="group"
        aria-label={t('timeline.fifaFilter.label')}
        className="flex shrink-0 items-center rounded-md bg-muted p-0.5"
      >
        {FIFA_ROW_KINDS.map(kind => (
          <button
            key={kind}
            type="button"
            aria-pressed={view.kind === kind}
            disabled={view.rows[kind] === 0}
            onClick={() => onChange({ kind })}
            className={cn(
              'h-5 rounded px-1.5 text-[11px] font-medium leading-none text-muted-foreground transition-colors',
              'hover:text-foreground disabled:pointer-events-none disabled:opacity-40',
              view.kind === kind && 'bg-background text-foreground shadow-sm'
            )}
          >
            {t(`timeline.fifaFilter.${kind}`)}
          </button>
        ))}
      </div>
      <select
        className="h-6 min-w-0 flex-1 truncate rounded-md border border-input bg-background px-1 text-[11px] text-foreground"
        aria-label={t('timeline.fifaFilter.team')}
        value={view.team}
        onChange={event => onChange({ team: event.target.value })}
      >
        {view.teams.map(({ code, side, name }) => (
          <option key={code} value={code}>
            {side
              ? t(`timeline.fifaFilter.${side}`, { name: name ?? code })
              : code}
          </option>
        ))}
        <option value={ALL_TEAMS}>{t('timeline.fifaFilter.allTeams')}</option>
      </select>
      {ownMode && (
        <button
          type="button"
          aria-pressed={ownMode === 'subcategory'}
          aria-label={t('timeline.grouping.ownBySubcategory')}
          title={t('timeline.grouping.ownBySubcategory')}
          onClick={() =>
            onOwnModeChange(
              ownMode === 'subcategory' ? 'category' : 'subcategory'
            )
          }
          className={cn(
            'flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground',
            ownMode === 'subcategory' && 'bg-muted text-foreground'
          )}
        >
          <ListTree className="size-3.5" />
        </button>
      )}
    </div>
  )
}
