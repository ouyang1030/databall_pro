import { useTranslation } from 'react-i18next'
import type { FifaTimelineSummary } from '@/lib/bindings'
import {
  FIFA_ROW_KINDS,
  choiceCounts,
  type FifaTimelineChoice,
} from '../utils/fifaTimeline'

const toggled = <T,>(list: T[], item: T, on: boolean): T[] =>
  on
    ? [...list.filter(other => other !== item), item]
    : list.filter(other => other !== item)

interface FifaTimelineSelectionProps {
  timelines: FifaTimelineSummary[]
  choice: FifaTimelineChoice
  onChange: (choice: FifaTimelineChoice) => void
  synchronized: boolean
  /** Annotations of other coders already in the project. */
  otherAnnotations: number
}

export function FifaTimelineSelection({
  timelines,
  choice,
  onChange,
  synchronized,
  otherAnnotations,
}: FifaTimelineSelectionProps) {
  const { t } = useTranslation()
  const timeline = timelines.find(t => t.path === choice.path)
  const counts = timeline ? choiceCounts(timeline, choice.teams) : null
  const total = counts
    ? choice.kinds.reduce((sum, kind) => sum + counts[kind], 0)
    : 0

  return (
    <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3 text-start text-xs">
      <label className="block space-y-1">
        <span className="font-medium text-foreground">
          {t('pitch.fifaTimeline.title')}
        </span>
        <select
          className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
          value={choice.path ?? ''}
          onChange={event => {
            const next = timelines.find(t => t.path === event.target.value)
            onChange({
              path: next?.path ?? null,
              kinds: choice.kinds,
              teams: next ? [...next.teams] : choice.teams,
            })
          }}
        >
          {timelines.map(option => (
            <option key={option.path} value={option.path}>
              {option.name} ·{' '}
              {t('pitch.fifaTimeline.attributes', {
                count: option.attributeCount,
              })}
            </option>
          ))}
          <option value="">{t('pitch.fifaTimeline.none')}</option>
        </select>
      </label>
      {timeline && counts && (
        <>
          <fieldset className="space-y-1">
            <legend className="text-muted-foreground">
              {t('pitch.fifaTimeline.rows')}
            </legend>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {FIFA_ROW_KINDS.map(kind => (
                <label
                  key={kind}
                  className="flex items-center gap-1.5 text-foreground"
                  title={
                    kind === 'event'
                      ? t('pitch.fifaTimeline.eventHint')
                      : undefined
                  }
                >
                  <input
                    type="checkbox"
                    checked={choice.kinds.includes(kind)}
                    onChange={event =>
                      onChange({
                        ...choice,
                        kinds: toggled(
                          choice.kinds,
                          kind,
                          event.target.checked
                        ),
                      })
                    }
                  />
                  {t(`pitch.fifaTimeline.kind.${kind}`)}
                  <span className="text-muted-foreground tabular-nums">
                    {counts[kind]}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {timeline.teams.length > 0 && (
            <fieldset className="space-y-1">
              <legend className="text-muted-foreground">
                {t('pitch.fifaTimeline.teams')}
              </legend>
              <div className="flex flex-wrap gap-x-3 gap-y-1">
                {timeline.teams.map(team => (
                  <label
                    key={team}
                    className="flex items-center gap-1.5 text-foreground"
                  >
                    <input
                      type="checkbox"
                      checked={choice.teams.includes(team)}
                      onChange={event =>
                        onChange({
                          ...choice,
                          teams: toggled(
                            choice.teams,
                            team,
                            event.target.checked
                          ),
                        })
                      }
                    />
                    {team}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <p className="text-muted-foreground">
            {t('pitch.fifaTimeline.total', { count: total })}
          </p>
          {otherAnnotations > 0 && (
            <p className="text-muted-foreground">
              {t('pitch.fifaTimeline.otherCoders', { count: otherAnnotations })}
            </p>
          )}
        </>
      )}
      {!synchronized && (
        <p className="text-amber-600 dark:text-amber-400">
          {t('pitch.fifaTimeline.unsynchronized')}
        </p>
      )}
    </div>
  )
}
