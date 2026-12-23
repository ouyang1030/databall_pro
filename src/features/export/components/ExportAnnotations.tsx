import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { Annotation } from '@/lib/bindings'
import { teamLabel } from '@/features/annotation/utils/annotationTeam'
import { TimelineFilterBar } from '@/features/timeline/components/TimelineFilterBar'
import { TimelineFilterMenu } from '@/features/timeline/components/TimelineFilterMenu'
import { Segments } from '@/shared/components/Segments'
import type { ExportSelection } from '../hooks/useExportSelection'
import { annotationText, type ExportScope } from '../utils/annotationSelection'

/** Rows drawn at once; a FIFA delivery holds thousands. */
const PAGE = 200

export interface ExportGroup {
  key: string
  name: string
  hint?: string
  annotations: Annotation[]
}

interface ExportAnnotationsProps {
  selection: ExportSelection
  groups: ExportGroup[]
  timeOf: (annotation: Annotation) => string
  lengthOf?: (annotation: Annotation) => string
  disabled?: boolean
  /** With it, a row plays; `playing` marks the one that does. */
  onPlay?: (annotation: Annotation) => void
  playing?: (annotation: Annotation) => boolean
}

/** Which annotations to export: a scope, then what to leave out of it. */
export function ExportAnnotations({
  selection,
  groups,
  timeOf,
  lengthOf,
  disabled = false,
  onPlay,
  playing,
}: ExportAnnotationsProps) {
  const { t } = useTranslation()
  const { scope, counts, filter, options, missing } = selection
  const scopes = (['all', 'filter', 'playlist'] as const).flatMap(
    (value: ExportScope) => {
      const count = counts[value]
      return count === null
        ? []
        : [{ value, label: t(`export.scope.${value}`, { count }) }]
    }
  )
  const empty =
    counts.all === 0
      ? 'export.unavailable.noAnnotations'
      : scope === 'filter' && counts.filter === 0
        ? 'timeline.filter.noMatch'
        : null
  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Segments
          name="export-scope"
          label={t('export.scope.label')}
          value={scope}
          options={scopes}
          onChange={selection.setScope}
        />
        {scope === 'filter' && !disabled && (
          <TimelineFilterMenu
            inDialog
            filter={filter}
            options={options}
            onChange={selection.changeFilter}
          />
        )}
      </div>
      {scope === 'filter' && (
        <TimelineFilterBar
          filter={filter}
          teams={options.teams}
          onChange={selection.changeFilter}
        />
      )}
      {scope === 'playlist' && missing > 0 && (
        <p className="text-xs text-muted-foreground">
          {t('export.scope.missing', { count: missing })}
        </p>
      )}
      <div className="max-h-72 min-h-16 overflow-y-auto rounded-md border border-border">
        {groups.map(group => (
          <Group
            // Another scope starts with its groups as they are at first.
            key={`${scope}:${group.key}`}
            group={group}
            isOpenAtFirst={selection.annotations.length <= PAGE}
            selection={selection}
            timeOf={timeOf}
            lengthOf={lengthOf}
            onPlay={onPlay}
            playing={playing}
          />
        ))}
        {empty && (
          <p className="p-6 text-center text-sm text-muted-foreground">
            {t(empty)}
          </p>
        )}
      </div>
    </fieldset>
  )
}

function Group({
  group: { name, hint, annotations },
  isOpenAtFirst,
  selection,
  timeOf,
  lengthOf,
  onPlay,
  playing,
}: Omit<ExportAnnotationsProps, 'groups' | 'disabled'> & {
  group: ExportGroup
  isOpenAtFirst: boolean
}) {
  const { t } = useTranslation()
  const [isOpen, setIsOpen] = useState(isOpenAtFirst)
  const [limit, setLimit] = useState(PAGE)
  const { isChosen, choose, options } = selection
  const chosen = annotations.filter(isChosen).length
  return (
    <section aria-label={name}>
      <div className="sticky top-0 z-10 flex items-center gap-2 bg-panel-raised px-2 py-1.5 text-xs font-medium">
        <input
          type="checkbox"
          aria-label={name}
          checked={chosen === annotations.length}
          ref={element => {
            if (element)
              element.indeterminate = chosen > 0 && chosen < annotations.length
          }}
          onChange={() => choose(annotations, chosen < annotations.length)}
        />
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => setIsOpen(!isOpen)}
          className="flex min-w-0 flex-1 items-center gap-1 text-start"
        >
          <ChevronRight
            aria-hidden="true"
            className={cn(
              'size-3 shrink-0 transition-transform',
              isOpen ? 'rotate-90' : 'rtl:rotate-180'
            )}
          />
          <span className="truncate">{name}</span>
          <span className="ms-auto shrink-0 tabular-nums text-muted-foreground">
            {chosen} / {annotations.length}
          </span>
        </button>
      </div>
      {hint && (
        <p className="px-2 py-1 text-xs text-muted-foreground">{hint}</p>
      )}
      {isOpen && (
        // Every row in the list's own columns, so times and teams line up.
        <ul
          className={cn(
            'grid gap-x-3',
            lengthOf
              ? 'grid-cols-[auto_auto_auto_auto_minmax(0,1fr)]'
              : 'grid-cols-[auto_auto_auto_minmax(0,1fr)]'
          )}
        >
          {annotations.slice(0, limit).map(annotation => {
            const text = annotationText(annotation)
            const row = (
              <>
                <span className="min-w-26 font-mono tabular-nums text-muted-foreground">
                  {timeOf(annotation)}
                </span>
                {lengthOf && (
                  <span className="min-w-10 text-end tabular-nums text-muted-foreground">
                    {lengthOf(annotation)}
                  </span>
                )}
                <span className="max-w-32 truncate text-muted-foreground">
                  {annotation.team &&
                    teamLabel(t, annotation.team, options.teams ?? {})}
                </span>
                <span className="truncate" title={text}>
                  {text}
                </span>
              </>
            )
            const rowClass =
              'col-[2/-1] grid grid-cols-subgrid items-baseline py-1 text-start'
            const id = `export-${annotation.id}`
            return (
              <li
                key={annotation.id}
                className="col-span-full grid grid-cols-subgrid items-center px-2 ps-6 text-xs hover:bg-panel-hover has-aria-current:bg-panel-active"
              >
                <input
                  id={id}
                  type="checkbox"
                  aria-label={`${timeOf(annotation)} ${text}`}
                  checked={isChosen(annotation)}
                  onChange={e => choose([annotation], e.target.checked)}
                />
                {onPlay ? (
                  <button
                    type="button"
                    aria-current={playing?.(annotation) || undefined}
                    onClick={() => onPlay(annotation)}
                    className={rowClass}
                  >
                    {row}
                  </button>
                ) : (
                  <label htmlFor={id} className={rowClass}>
                    {row}
                  </label>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {isOpen && annotations.length > limit && (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 w-full text-xs"
          onClick={() => setLimit(limit + PAGE)}
        >
          {t('export.scope.more', { count: annotations.length - limit })}
        </Button>
      )}
    </section>
  )
}
