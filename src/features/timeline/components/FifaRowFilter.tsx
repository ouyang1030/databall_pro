import { useTranslation } from 'react-i18next'
import type { TimelineFifaFilter } from '@/shared/stores/uiStore'
import {
  ALL_TEAMS,
  FIFA_ROW_KINDS,
  type FifaRowFilterView,
} from '../utils/fifaRowFilter'
import { SegmentedButtons } from './SegmentedButtons'

interface FifaRowFilterProps {
  view: FifaRowFilterView
  onChange: (change: Partial<TimelineFifaFilter>) => void
}

/** The Timeline header's FIFA row filter: kind (segmented) and team. */
export function FifaRowFilter({ view, onChange }: FifaRowFilterProps) {
  const { t } = useTranslation()
  return (
    <div className="flex w-full min-w-0 items-center gap-1.5">
      <SegmentedButtons
        label={t('timeline.fifaFilter.label')}
        options={FIFA_ROW_KINDS.map(kind => ({
          value: kind,
          label: t(`timeline.fifaFilter.${kind}`),
          disabled: view.rows[kind] === 0,
        }))}
        value={view.kind}
        onChange={kind => onChange({ kind })}
      />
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
