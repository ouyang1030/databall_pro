import { useTranslation } from 'react-i18next'

import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

export interface DistanceDisplayControlProps {
  showDistance: boolean
  onShowDistance: (show: boolean) => void
  accent?: 'sky' | 'amber'
  labelKey?: string
}

/** Shared final-row control for any effect that can display calibrated
 * distance labels. Callers deliberately render it after every visual setting. */
export function DistanceDisplayControl({
  showDistance,
  onShowDistance,
  accent = 'sky',
  labelKey = 'telestration.vfx.arrowShowDistance',
}: DistanceDisplayControlProps) {
  const { t } = useTranslation()
  const activeCls =
    accent === 'amber'
      ? 'border-amber-400/60 bg-amber-400/10'
      : 'border-sky-500/60 bg-sky-500/10'
  const activeLabelCls = accent === 'amber' ? 'text-amber-300' : 'text-sky-300'
  const activeHintCls =
    accent === 'amber' ? 'text-amber-400/70' : 'text-sky-400/70'
  const checkedSwitchCls =
    accent === 'amber'
      ? 'data-[state=checked]:bg-amber-400 focus-visible:ring-amber-400/35'
      : 'data-[state=checked]:bg-sky-500 focus-visible:ring-sky-500/35'

  return (
    <div
      className={cn(
        'flex items-center justify-between gap-3 rounded border px-2.5 py-2 transition-colors',
        showDistance
          ? activeCls
          : 'border-border bg-workspace/40 hover:border-divider-strong'
      )}
    >
      <div className="min-w-0">
        <Label
          className={cn(
            'text-xs transition-colors',
            showDistance ? activeLabelCls : 'text-foreground'
          )}
        >
          {t(labelKey)}
        </Label>
        <p
          className={cn(
            'mt-0.5 text-[10px] leading-tight transition-colors',
            showDistance ? activeHintCls : 'text-foreground-subtle'
          )}
        >
          {t('telestration.vfx.distanceNeedsCalibration')}
        </p>
      </div>
      <Switch
        className={checkedSwitchCls}
        size="sm"
        checked={showDistance}
        onCheckedChange={onShowDistance}
        aria-label={t(labelKey)}
      />
    </div>
  )
}
