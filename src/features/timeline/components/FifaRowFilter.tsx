import { useTranslation } from 'react-i18next'
import { Info, ListTree } from 'lucide-react'
import type {
  TimelineFifaFilter,
  TimelineTeamChoice,
} from '@/shared/stores/uiStore'
import { cn } from '@/lib/utils'
import {
  TEAM_SIDES,
  teamLabel,
} from '@/features/annotation/utils/annotationTeam'
import {
  ALL_TEAMS,
  FIFA_ROW_KINDS,
  type FifaRowFilterView,
  type TeamFilterView,
} from '../utils/fifaRowFilter'
import type { TimelineGroupingMode } from '../utils/groupAnnotations'

/** The team choice: home, away or both; annotations without one always show. */
export function TeamChoiceSelect({
  teams,
  onChange,
}: {
  teams: TeamFilterView
  onChange: (team: TimelineTeamChoice) => void
}) {
  const { t } = useTranslation()
  return (
    <select
      className="h-6 min-w-0 flex-1 truncate rounded-md border border-input bg-background px-1 text-[11px] text-foreground"
      aria-label={t('annotation.team.label')}
      value={teams.team}
      onChange={event => onChange(event.target.value as TimelineTeamChoice)}
    >
      {TEAM_SIDES.map(side => (
        <option key={side} value={side}>
          {teamLabel(t, side, teams.names)}
        </option>
      ))}
      <option value={ALL_TEAMS}>{t('annotation.team.both')}</option>
    </select>
  )
}

/** FIFA annotations of the first import format show as plain rows. */
export function LegacyFifaHint() {
  const { t } = useTranslation()
  return (
    <span
      role="img"
      aria-label={t('timeline.fifaFilter.legacy')}
      title={t('timeline.fifaFilter.legacy')}
      className="flex size-6 shrink-0 items-center justify-center text-amber-600 dark:text-amber-400"
    >
      <Info className="size-3.5" />
    </span>
  )
}

interface FifaRowFilterProps {
  view: FifaRowFilterView
  teams: TeamFilterView | null
  onChange: (change: Partial<TimelineFifaFilter>) => void
  /** How the other annotations' rows group; null when they cannot switch. */
  ownMode: TimelineGroupingMode | null
  onOwnModeChange: (mode: TimelineGroupingMode) => void
}

/**
 * The Timeline header's FIFA row filter: kind (segmented) and team, then the
 * switch that groups the other annotations' rows by subcategory.
 */
export function FifaRowFilter({
  view,
  teams,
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
      {teams && (
        <TeamChoiceSelect teams={teams} onChange={team => onChange({ team })} />
      )}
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
