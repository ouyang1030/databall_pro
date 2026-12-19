import { useTranslation } from 'react-i18next'
import type { TimelineFifaFilter } from '@/shared/stores/uiStore'
import { cn } from '@/lib/utils'
import {
  ALL_TEAMS,
  FIFA_ROW_KINDS,
  type FifaRowFilterView,
} from '../utils/fifaRowFilter'

interface FifaRowFilterProps {
  view: FifaRowFilterView
  onChange: (change: Partial<TimelineFifaFilter>) => void
}

/**
 * The Timeline header's choice of FIFA rows: the kind of row as a segmented
 * switch, one click each, and the team, whose names can be long, as a select.
 */
export function FifaRowFilter({ view, onChange }: FifaRowFilterProps) {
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
    </div>
  )
}
