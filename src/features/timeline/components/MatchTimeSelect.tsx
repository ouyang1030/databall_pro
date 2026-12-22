import { useTranslation } from 'react-i18next'
import { scopes, timeLabel, type TimeScope } from '../utils/matchTime'
import type { TimelineFilter } from '../utils/timelineFilter'

interface TimeSelectProps {
  filter: TimelineFilter
  onChange: (filter: TimelineFilter) => void
}

export function TimeSelect({ filter, onChange }: TimeSelectProps) {
  const { t } = useTranslation()
  return (
    <select
      className="h-6 max-w-36 rounded border bg-background text-xs"
      aria-label={t('analysis.descriptiveStats.timeScope')}
      value={filter.time ?? 'all'}
      onChange={e => onChange({ ...filter, time: e.target.value as TimeScope })}
    >
      {scopes.map(scope => (
        <option key={scope} value={scope}>
          {timeLabel(scope, t)}
        </option>
      ))}
    </select>
  )
}
