import { useTranslation } from 'react-i18next'
import type { TimelineFifaFilter } from '@/shared/stores/uiStore'
import {
  FifaRowFilter,
  LegacyFifaHint,
  TeamChoiceSelect,
} from './FifaRowFilter'
import type { TimelineGroupingMode } from '../utils/groupAnnotations'
import type { TimelineRows } from '../utils/timelineRows'

interface TimelineRowControlProps {
  rows: TimelineRows
  onGroupingChange: (mode: TimelineGroupingMode) => void
  onFilterChange: (change: Partial<TimelineFifaFilter>) => void
}

/**
 * What the Timeline's rows are: FIFA's row filter, or the Category/Subcategory
 * switch or the name of the only grouping; and the team choice while any
 * annotation has a team. The Matrix window shows the same.
 */
export function TimelineRowControl({
  rows,
  onGroupingChange,
  onFilterChange,
}: TimelineRowControlProps) {
  const { t } = useTranslation()
  // An import replaces every FIFA annotation: the first format's never show
  // beside FIFA's rows.
  if (rows.fifa)
    return (
      <FifaRowFilter
        view={rows.fifa}
        teams={rows.teams}
        onChange={onFilterChange}
        ownMode={rows.canSwitch ? rows.mode : null}
        onOwnModeChange={onGroupingChange}
      />
    )
  const name =
    rows.mode === 'category'
      ? t('timeline.grouping.category')
      : t('timeline.grouping.subcategory')
  return (
    <div className="flex w-full min-w-0 items-center gap-1.5">
      {rows.canSwitch ? (
        <button
          type="button"
          className="min-w-0 flex-1 text-start text-xs font-medium text-muted-foreground truncate hover:text-foreground transition-colors cursor-pointer select-none"
          aria-label={t('timeline.grouping.label')}
          onClick={() =>
            onGroupingChange(
              rows.mode === 'category' ? 'subcategory' : 'category'
            )
          }
        >
          {name}
        </button>
      ) : (
        // One level only: the header names the grouping, with nothing to switch to.
        <span className="min-w-0 flex-1 text-start text-xs font-medium text-muted-foreground truncate select-none">
          {name}
        </span>
      )}
      {rows.teams && (
        <TeamChoiceSelect
          teams={rows.teams}
          onChange={team => onFilterChange({ team })}
        />
      )}
      {rows.legacyFifa && <LegacyFifaHint />}
    </div>
  )
}
