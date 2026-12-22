import { Info } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { TimelineGroupingMode } from '../utils/groupAnnotations'
import type { TimelineRows } from '../utils/timelineRows'

interface TimelineRowControlProps {
  rows: TimelineRows
  onGroupingChange: (mode: TimelineGroupingMode) => void
}

/**
 * What the Timeline's rows are: the Category/Subcategory switch, or the name of
 * the only grouping. FIFA's rows stay as they are. The Matrix window shows the
 * same.
 */
export function TimelineRowControl({
  rows,
  onGroupingChange,
}: TimelineRowControlProps) {
  const { t } = useTranslation()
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
      {rows.legacyFifa && (
        <span
          role="img"
          aria-label={t('timeline.fifaFilter.legacy')}
          title={t('timeline.fifaFilter.legacy')}
          className="flex size-6 shrink-0 items-center justify-center text-amber-600 dark:text-amber-400"
        >
          <Info className="size-3.5" />
        </span>
      )}
    </div>
  )
}
