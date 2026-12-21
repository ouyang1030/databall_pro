import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { trackGroupLabel, type TrackGroup } from '../utils/groupAnnotations'

interface TrackLabelsProps {
  groups: TrackGroup[]
  /** Shown in place of the rows when there are none. */
  empty?: ReactNode
}

export function TrackLabels({ groups, empty }: TrackLabelsProps) {
  const { t } = useTranslation()

  if (groups.length === 0) {
    return (
      <div className="h-24 flex flex-col items-center justify-center gap-1 text-foreground-subtle text-[10px] italic px-2 text-center">
        {empty ?? t('timeline.noTracks', { defaultValue: 'No tracks' })}
      </div>
    )
  }

  return (
    <div className="w-full flex flex-col min-h-[100px] bg-panel">
      {groups.map(group => {
        const displayLabel = trackGroupLabel(group.label, t)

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
