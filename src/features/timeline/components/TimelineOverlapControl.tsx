import { Layers2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

interface TimelineOverlapControlProps {
  enabled: boolean
  count: number
  onToggle: () => void
  onNext: () => void
}

export function TimelineOverlapControl({
  enabled,
  count,
  onToggle,
  onNext,
}: TimelineOverlapControlProps) {
  const { t } = useTranslation()
  const label = t('timeline.overlap.label')
  const summary = t(
    count ? 'timeline.overlap.count' : 'timeline.overlap.empty',
    {
      count,
    }
  )
  const stopActivationKeys = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
  }
  return (
    <span className="relative inline-flex">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className={cn(
              'h-6 w-6',
              enabled && 'text-timeline-overlap bg-timeline-overlap/10'
            )}
            aria-label={enabled ? `${label} · ${summary}` : label}
            aria-pressed={enabled}
            onClick={onToggle}
            onKeyDown={stopActivationKeys}
          >
            <Layers2 className="h-3 w-3" aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {label}
          {enabled && <div>{summary}</div>}
        </TooltipContent>
      </Tooltip>
      {enabled && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              data-overlap-count={count}
              aria-label={t('timeline.overlap.next')}
              disabled={!count}
              className="absolute -top-1 -end-1 z-10 h-3.5 min-w-3.5 rounded-full bg-timeline-overlap px-0.5 text-[9px] leading-[14px] font-medium text-background cursor-pointer disabled:cursor-default focus-visible:outline-2 focus-visible:outline-ring"
              onClick={onNext}
              onKeyDown={stopActivationKeys}
            >
              {count > 99 ? '99+' : count}
            </button>
          </TooltipTrigger>
          <TooltipContent>
            {count ? t('timeline.overlap.next') : summary}
          </TooltipContent>
        </Tooltip>
      )}
    </span>
  )
}
