import { useTranslation } from 'react-i18next'
import type { TrackGroup } from '../utils/groupAnnotations'

interface TrackLabelsProps {
  groups: TrackGroup[]
}

export function TrackLabels({ groups }: TrackLabelsProps) {
  const { t } = useTranslation()

  if (groups.length === 0) {
    return (
      <div className="h-24 flex items-center justify-center text-foreground-subtle text-[10px] italic px-2 text-center">
        {t('timeline.noTracks', { defaultValue: 'No tracks' })}
      </div>
    )
  }

  return (
    <div className="w-full flex flex-col min-h-[100px] bg-panel">
      {groups.map(group => {
        const displayLabel =
          group.label === 'Uncategorized'
            ? t('timeline.uncategorized', { defaultValue: 'Uncategorized' })
            : group.label

        return (
          <div
            key={group.key}
            className="flex items-center h-8 px-3 border-b border-border/50 text-xs font-medium text-muted-foreground truncate bg-panel border-r border-border z-10"
            title={displayLabel}
          >
            {displayLabel}
          </div>
        )
      })}
    </div>
  )
}
