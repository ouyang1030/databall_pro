import { useTranslation } from 'react-i18next'
import type { TimelineFifaFilter } from '@/shared/stores/uiStore'
import { FifaRowFilter } from './FifaRowFilter'
import type { TimelineGroupingMode } from '../utils/groupAnnotations'
import type { TimelineRows } from '../utils/timelineRows'

interface TimelineRowControlProps {
  rows: TimelineRows
  onGroupingChange: (mode: TimelineGroupingMode) => void
  onFifaChange: (change: Partial<TimelineFifaFilter>) => void
}

/**
 * What the Timeline's rows are: FIFA's row filter, the Category/Subcategory
 * switch, or the name of the only grouping. The Matrix window shows the same.
 */
export function TimelineRowControl({
  rows,
  onGroupingChange,
  onFifaChange,
}: TimelineRowControlProps) {
  const { t } = useTranslation()
  if (rows.kind === 'fifa')
    return (
      <FifaRowFilter
        view={rows.view}
        onChange={onFifaChange}
        ownMode={rows.canSwitch ? rows.mode : null}
        onOwnModeChange={onGroupingChange}
      />
    )
  const name =
    rows.mode === 'category'
      ? t('timeline.grouping.category')
      : t('timeline.grouping.subcategory')
  if (!rows.canSwitch)
    // One level only: the header names the grouping, with nothing to switch to.
    return (
      <span className="w-full text-start text-xs font-medium text-muted-foreground truncate select-none">
        {name}
      </span>
    )
  return (
    <button
      type="button"
      className="w-full text-start text-xs font-medium text-muted-foreground truncate hover:text-foreground transition-colors cursor-pointer select-none"
      aria-label={t('timeline.grouping.label')}
      onClick={() =>
        onGroupingChange(rows.mode === 'category' ? 'subcategory' : 'category')
      }
    >
      {name}
    </button>
  )
}
