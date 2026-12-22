import { useState, type MouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import type {
  ProviderAnalysisData,
  ProviderAnalysisEvent,
} from '@/lib/bindings'
import { eventMoment, type DataClock } from '../utils/eventScope'
import { PITCH_VIEW } from '../utils/passes'
import { providerPlayerLabel, providerTeamLabel } from '../utils/providerLabels'
import { PitchMarkings } from './PitchMarkings'
import { StatsReview } from './StatsReview'

/** Event families the overview plots. */
const EVENT_TYPES = ['pass', 'shot', 'dribble', 'tackle'] as const
type EventType = (typeof EVENT_TYPES)[number]

const EVENT_COLORS: Record<EventType, string> = {
  pass: '#C084FC', // Purple 400
  shot: '#F97316', // Orange 500
  dribble: '#EAB308', // Yellow 500
  tackle: '#22C55E', // Green 500
}

const typeOf = ({ eventType }: ProviderAnalysisEvent) =>
  eventType === 'own_goal'
    ? 'shot'
    : EVENT_TYPES.find(type => type === eventType)

interface EventOverviewProps {
  active: boolean
  data: ProviderAnalysisData
  /** The events of the chosen team, time and annotations. */
  events: ProviderAnalysisEvent[]
  clock: DataClock
  toVideo: ((time: number) => number) | null
  onJump: () => void
}

/** The four main kinds of event where they start, both teams as in the match,
 *  and the clip of each. */
export function EventOverview({
  active,
  data,
  events,
  clock,
  toVideo,
  onJump,
}: EventOverviewProps) {
  const { t } = useTranslation()
  const [hidden, setHidden] = useState<EventType[]>([])
  const [selected, setSelected] = useState<string>()
  const [hovered, setHovered] = useState<{ i: number; x: number; y: number }>()
  if (!active) return null

  const typed = events
    .flatMap(event => {
      const type = typeOf(event)
      return type ? [{ event, type }] : []
    })
    .sort((a, b) => a.event.timestamp - b.event.timestamp)
  const shown = typed.filter(({ type }) => !hidden.includes(type))
  const unplaced = shown.filter(
    ({ event }) => event.x === null || event.y === null
  ).length
  const index = shown.findIndex(({ event }) => event.eventId === selected)
  const teamName = ({ teamSide, teamId }: ProviderAnalysisEvent) => {
    const team = teamSide ?? teamId
    return team ? providerTeamLabel(data, team) : undefined
  }
  const nameOf = (event: ProviderAnalysisEvent) =>
    event.playerId
      ? providerPlayerLabel(data, event.playerId)
      : (teamName(event) ?? t('analysis.explorer.unknownPlayer'))
  const typeName = (type: EventType) => t(`analysis.eventDistribution.${type}`)
  const moments = shown.map(({ event, type }) => ({
    ...eventMoment(event.timestamp, event.periodId, clock, toVideo),
    caption: nameOf(event),
    tag: { text: typeName(type), color: EVENT_COLORS[type] },
  }))
  const hover = (i: number) => (pointer: MouseEvent<SVGCircleElement>) => {
    const rect = pointer.currentTarget.ownerSVGElement?.getBoundingClientRect()
    if (rect)
      setHovered({
        i,
        x: pointer.clientX - rect.left,
        y: pointer.clientY - rect.top,
      })
  }
  const tip = hovered && shown[hovered.i]
  const dots = shown.map((of, i) => ({ ...of, i }))
  const { x, y, width, height } = PITCH_VIEW

  return (
    <div className="grid min-w-0 basis-full grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] items-start gap-4 text-xs">
      <div className="min-w-0 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          {EVENT_TYPES.map(type => {
            const isOn = !hidden.includes(type)
            return (
              <button
                key={type}
                type="button"
                aria-pressed={isOn}
                onClick={() =>
                  setHidden(
                    isOn ? [...hidden, type] : hidden.filter(of => of !== type)
                  )
                }
                className={cn(
                  'flex h-8 items-center gap-2 rounded-md border px-2.5 hover:bg-muted',
                  isOn
                    ? 'border-border'
                    : 'border-dashed border-border text-muted-foreground'
                )}
              >
                {/* A ring while the kind is off. */}
                <span
                  className="size-2.5 rounded-full border-2"
                  style={{
                    borderColor: EVENT_COLORS[type],
                    background: isOn ? EVENT_COLORS[type] : undefined,
                  }}
                />
                {typeName(type)}{' '}
                <span className="font-semibold tabular-nums">
                  {typed.filter(of => of.type === type).length}
                </span>
              </button>
            )
          })}
        </div>
        <div className="relative" dir="ltr">
          <svg
            role="img"
            aria-label={t('analysis.eventDistribution.title')}
            viewBox={`${x} ${y} ${width} ${height}`}
            className="w-full rounded-lg border border-border bg-workspace select-none"
            style={{ aspectRatio: width / height }}
          >
            <PitchMarkings />
            {/* The chosen event lies on top of the others. */}
            {[
              ...dots.filter(({ i }) => i !== index),
              ...dots.filter(({ i }) => i === index),
            ].map(({ event, type, i }) =>
              event.x === null || event.y === null ? null : (
                <circle
                  key={event.eventId}
                  data-event={event.eventId}
                  cx={event.x}
                  cy={-event.y}
                  r={i === index || i === hovered?.i ? 1.6 : 0.95}
                  fill={EVENT_COLORS[type]}
                  stroke={i === index ? '#FFFFFF' : undefined}
                  strokeWidth="0.5"
                  className="cursor-pointer"
                  onMouseEnter={hover(i)}
                  onMouseLeave={() => setHovered(undefined)}
                  onClick={() => setSelected(event.eventId)}
                />
              )
            )}
          </svg>
          {hovered && tip && (
            <div
              className="pointer-events-none absolute z-50 -translate-y-1/2 rounded-lg border border-border bg-popover px-2.5 py-1.5 text-popover-foreground shadow-xl"
              style={{ left: hovered.x + 12, top: hovered.y - 12 }}
            >
              <p className="font-semibold">
                {[nameOf(tip.event), tip.event.playerId && teamName(tip.event)]
                  .filter(Boolean)
                  .join(', ')}
              </p>
              <p>
                {typeName(tip.type)}{' '}
                <span className="font-mono text-muted-foreground">
                  {moments[hovered.i]?.clock}
                </span>
              </p>
            </div>
          )}
        </div>
        {unplaced > 0 && (
          <p className="text-muted-foreground">
            {t('analysis.explorer.unplaced', { n: unplaced })}
          </p>
        )}
      </div>
      {moments.length > 0 ? (
        <StatsReview
          // Another set of events ends the review of the former.
          key={shown.map(({ event }) => event.eventId).join()}
          moments={moments}
          selected={index < 0 ? undefined : index}
          onSelect={i => setSelected(shown[i]?.event.eventId)}
          onJump={onJump}
        />
      ) : (
        <p className="py-12 text-center text-sm text-muted-foreground">
          {t('analysis.scope.empty')}
        </p>
      )}
    </div>
  )
}
