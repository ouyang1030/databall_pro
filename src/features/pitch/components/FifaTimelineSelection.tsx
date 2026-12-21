import { useTranslation } from 'react-i18next'
import type { FifaTimelineSummary, TeamSide } from '@/lib/bindings'
import {
  TEAM_SIDES,
  teamLabel,
  type TeamNames,
} from '@/features/annotation/utils/annotationTeam'
import {
  FIFA_ROW_KINDS,
  choiceCounts,
  timelineSides,
  undecidedTeams,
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
  /** The bundle's team names, as the dialog edits them. */
  teamNames: TeamNames
}

export function FifaTimelineSelection({
  timelines,
  choice,
  onChange,
  synchronized,
  otherAnnotations,
  teamNames,
}: FifaTimelineSelectionProps) {
  const { t } = useTranslation()
  const timeline = timelines.find(t => t.path === choice.path)
  const counts = timeline ? choiceCounts(timeline, choice.teams) : null
  const total = counts
    ? choice.kinds.reduce((sum, kind) => sum + counts[kind], 0)
    : 0
  const undecided = undecidedTeams(timelines, choice)
  // A side another code holds cannot be chosen: two codes are two teams.
  const takenBy = (side: TeamSide, code: string) =>
    timeline?.teams.some(
      other => other.code !== code && choice.sides[other.code] === side
    ) ?? false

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
              teams: next ? next.teams.map(team => team.code) : choice.teams,
              sides: next ? timelineSides(next) : choice.sides,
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
              <div className="space-y-1">
                {timeline.teams.map(({ code }) => {
                  const side = choice.sides[code] ?? null
                  const chosen = choice.teams.includes(code)
                  return (
                    <div key={code} className="flex items-center gap-2">
                      <label className="flex min-w-16 items-center gap-1.5 text-foreground">
                        <input
                          type="checkbox"
                          checked={chosen}
                          onChange={event =>
                            onChange({
                              ...choice,
                              teams: toggled(
                                choice.teams,
                                code,
                                event.target.checked
                              ),
                            })
                          }
                        />
                        {code}
                      </label>
                      <select
                        aria-label={t('pitch.fifaTimeline.side', { code })}
                        className={`h-7 min-w-0 flex-1 rounded-md border bg-background px-1 text-xs text-foreground ${
                          chosen && !side ? 'border-amber-500' : 'border-input'
                        }`}
                        value={side ?? ''}
                        onChange={event =>
                          onChange({
                            ...choice,
                            sides: {
                              ...choice.sides,
                              [code]: (event.target.value ||
                                null) as TeamSide | null,
                            },
                          })
                        }
                      >
                        <option value="">
                          {t('pitch.fifaTimeline.chooseSide')}
                        </option>
                        {TEAM_SIDES.map(option => (
                          <option
                            key={option}
                            value={option}
                            disabled={takenBy(option, code)}
                          >
                            {teamLabel(t, option, teamNames)}
                          </option>
                        ))}
                      </select>
                    </div>
                  )
                })}
              </div>
            </fieldset>
          )}
          {undecided.length > 0 && (
            <p role="alert" className="text-amber-600 dark:text-amber-400">
              {t('pitch.fifaTimeline.sideMissing', {
                codes: undecided.join(', '),
              })}
            </p>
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
