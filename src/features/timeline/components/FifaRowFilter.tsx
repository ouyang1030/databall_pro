import { useTranslation } from 'react-i18next'
import type { FifaRowKind } from '@/lib/bindings'
import type { TimelineFifaFilter } from '@/shared/stores/uiStore'
import {
  ALL_TEAMS,
  FIFA_ROW_KINDS,
  type FifaRowFilterView,
} from '../utils/fifaRowFilter'

interface FifaRowFilterProps {
  view: FifaRowFilterView
  onChange: (change: Partial<TimelineFifaFilter>) => void
}

const selectClass =
  'h-6 min-w-0 flex-1 rounded border border-input bg-background px-1 text-xs text-foreground'

/** The Timeline header's choice of FIFA rows: a kind of row and a team. */
export function FifaRowFilter({ view, onChange }: FifaRowFilterProps) {
  const { t } = useTranslation()
  return (
    <div className="flex w-full min-w-0 gap-1">
      <select
        className={selectClass}
        aria-label={t('timeline.fifaFilter.label')}
        value={view.kind}
        onChange={event =>
          onChange({ kind: event.target.value as FifaRowKind })
        }
      >
        {FIFA_ROW_KINDS.map(kind => (
          <option key={kind} value={kind} disabled={view.rows[kind] === 0}>
            {t(`timeline.fifaFilter.${kind}`)} · {view.rows[kind]}
          </option>
        ))}
      </select>
      <select
        className={selectClass}
        aria-label={t('timeline.fifaFilter.team')}
        value={view.team}
        onChange={event => onChange({ team: event.target.value })}
      >
        {view.teams.map(({ code, side }) => (
          <option key={code} value={code}>
            {side ? t(`timeline.fifaFilter.${side}`, { code }) : code}
          </option>
        ))}
        <option value={ALL_TEAMS}>{t('timeline.fifaFilter.allTeams')}</option>
      </select>
    </div>
  )
}
