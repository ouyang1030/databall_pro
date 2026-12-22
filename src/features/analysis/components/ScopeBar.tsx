import type { ComponentProps, ReactNode } from 'react'
import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { teamLabel } from '@/features/annotation/utils/annotationTeam'
import { TimelineFilterMenu } from '@/features/timeline/components/TimelineFilterMenu'
import type { useTimelineFilter } from '@/features/timeline/hooks/useTimelineFilter'
import {
  filterParts,
  type FilterPart,
} from '@/features/timeline/utils/filterText'
import { timeLabel } from '@/features/timeline/utils/matchTime'
import type { TimelineFilter } from '@/features/timeline/utils/timelineFilter'
import { cn } from '@/lib/utils'
import type { useAnnotated, useComparison } from '../hooks/useScope'
import { choosesAnnotations } from '../utils/eventScope'

interface Conditions {
  filter: TimelineFilter
  annotated: boolean
}

interface ScopeBarProps<T extends Conditions> {
  shared: ReturnType<typeof useTimelineFilter>
  /** The choice to use the annotations' time only. Without it `applied` says
   *  whether the annotation conditions limit the result. */
  range?: ReturnType<typeof useAnnotated>
  applied?: boolean
  /** The annotations' time in the data is unknown. */
  isUnmapped?: boolean
  comparison?: ReturnType<typeof useComparison<T>>
  /** The view shown is not the one compared. */
  isPinHidden?: boolean
  live?: T
  /** What else limits side A. */
  describe?: (conditions: T) => string | undefined
  /** The filter panel, where something else opens it too. */
  panel?: Pick<
    ComponentProps<typeof TimelineFilterMenu>,
    'forceOpen' | 'onClose' | 'onCloseAutoFocus'
  >
  /** Names the team and the time even where neither is limited. */
  isExplicit?: boolean
  /** The next step, while the conditions do not suffice. */
  hint?: string
  /** At the end of the row. */
  actions?: ReactNode
  children?: ReactNode
}

function Chip({
  part,
  isIdle = false,
  onRemove,
}: {
  part: FilterPart
  /** It does not limit the result shown. */
  isIdle?: boolean
  onRemove: (part: FilterPart) => void
}) {
  const { t } = useTranslation()
  const idle = isIdle ? t('analysis.scope.idle') : undefined
  return (
    <span
      className={cn(
        'inline-flex h-6 max-w-60 items-center gap-0.5 rounded border ps-1.5',
        isIdle
          ? 'border-dashed border-border text-muted-foreground'
          : 'border-transparent bg-primary/15 text-foreground'
      )}
    >
      <span
        className="truncate"
        title={[part.text, idle].filter(Boolean).join('\n')}
      >
        {part.text}
      </span>
      {idle && <span className="sr-only">({idle})</span>}
      <button
        type="button"
        className="rounded p-1 text-muted-foreground hover:text-foreground"
        aria-label={t('timeline.filter.remove', { name: part.text })}
        onClick={() => onRemove(part)}
      >
        <X className="size-2.5" aria-hidden="true" />
      </button>
    </span>
  )
}

/**
 * The project's filter above a result, the same as on the Timeline: the team
 * and the time, which always apply, then the annotations, dashed while they
 * do not. A comparison puts side A's fixed conditions above, column by column.
 */
export function ScopeBar<T extends Conditions>({
  shared: { filter, options, change },
  range,
  applied = false,
  isUnmapped = false,
  comparison,
  isPinHidden = false,
  live,
  describe,
  panel,
  isExplicit = false,
  hint,
  actions,
  children,
}: ScopeBarProps<T>) {
  const { t } = useTranslation()
  const pin = isPinHidden ? null : comparison?.pin
  const isNamed = isExplicit || !!pin
  const annotated = range?.annotated ?? applied
  const parts = filterParts(filter, t, options.teams ?? undefined)
  const chip = (key: string) => {
    const part = parts.find(part => part.key === key)
    return part && <Chip part={part} onRemove={p => change(p.without)} />
  }
  const others = parts.filter(({ key }) => key !== 'team' && key !== 'time')
  const teamText = (of: TimelineFilter) =>
    of.team
      ? teamLabel(t, of.team, options.teams ?? {})
      : t('annotation.team.both')
  const reason = isUnmapped ? t('analysis.explorer.noClock') : undefined

  return (
    <div
      className={cn(
        'items-center gap-x-2 gap-y-1.5 text-xs',
        pin
          ? 'grid grid-cols-[auto_auto_auto_auto_minmax(0,1fr)_auto]'
          : 'flex flex-wrap'
      )}
    >
      {comparison && pin && (
        <>
          <span className="font-semibold">A</span>
          <span />
          <span>{teamText(pin.filter)}</span>
          <span>{timeLabel(pin.filter.time ?? 'all', t)}</span>
          <span>
            {[
              ...(pin.annotated
                ? filterParts(
                    { ...pin.filter, team: undefined, time: undefined },
                    t
                  ).map(({ text }) => text)
                : []),
              describe?.(pin),
            ]
              .filter(Boolean)
              .join(', ')}
          </span>
          <span className="flex items-center gap-1">
            <button
              type="button"
              className="h-7 rounded border border-border px-2 hover:bg-muted"
              onClick={() => live && comparison.compare(live)}
            >
              {t('analysis.compare.replace')}
            </button>
            <button
              type="button"
              className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label={t('analysis.compare.end')}
              title={t('analysis.compare.end')}
              onClick={comparison.end}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </span>
          <span className="font-semibold">B</span>
        </>
      )}
      <TimelineFilterMenu
        // A comparison starts with the filter open for side B.
        key={comparison?.started ?? 0}
        defaultOpen={!!pin}
        inDialog
        filter={filter}
        options={options}
        onChange={change}
        {...panel}
      />
      {chip('team') ?? (isNamed && <span>{teamText(filter)}</span>)}
      {chip('time') ??
        (isNamed && <span>{timeLabel(filter.time ?? 'all', t)}</span>)}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
        {others.length > 0 && (
          <span aria-hidden="true" className="h-4 border-s border-border" />
        )}
        {others.map(part => (
          <Chip
            key={part.key}
            part={part}
            isIdle={!annotated}
            onRemove={p => change(p.without)}
          />
        ))}
        {range && choosesAnnotations(filter) && (
          <label className="flex items-center gap-1.5" title={reason}>
            <input
              type="checkbox"
              checked={annotated}
              disabled={!annotated && isUnmapped}
              aria-description={reason}
              onChange={event => range.setAnnotated(event.target.checked)}
            />
            {t('analysis.explorer.annotated')}
          </label>
        )}
        {annotated && children}
        {annotated && reason && <span role="status">{reason}</span>}
        {range?.restored && (
          <span role="status" className="sr-only">
            {t('analysis.explorer.restored')}
          </span>
        )}
        {hint && (
          <span role="status" className="text-muted-foreground">
            {hint}
          </span>
        )}
      </div>
      {actions && <div className="ms-auto flex flex-wrap gap-2">{actions}</div>}
    </div>
  )
}

/** Begins a comparison with the conditions as they are. */
export function CompareButton<T>({
  comparison,
  live,
}: {
  comparison: ReturnType<typeof useComparison<T>>
  live: T
}) {
  const { t } = useTranslation()
  if (comparison.pin) return null
  return (
    <button
      type="button"
      className="ms-auto h-7 rounded border border-border px-2 text-xs hover:bg-muted"
      onClick={() => comparison.compare(live)}
    >
      {t('analysis.compare.start')}
    </button>
  )
}
