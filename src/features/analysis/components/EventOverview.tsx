import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import type {
  ProviderAnalysisData,
  ProviderAnalysisEvent,
} from '@/lib/bindings'
import { matchClock } from '../utils/eventScope'
import { providerPlayerLabel, providerTeamLabel } from '../utils/providerLabels'
import { PitchMarkings } from './PitchMarkings'

/** Event families the overview plots. */
export type EventType = 'pass' | 'shot' | 'dribble' | 'tackle'

const EVENT_COLORS: Record<EventType, string> = {
  pass: '#C084FC', // Purple 400
  shot: '#F97316', // Orange 500
  dribble: '#EAB308', // Yellow 500
  tackle: '#22C55E', // Green 500
}

interface ParsedEvent {
  id: string
  clock: string
  type: EventType
  x: number
  y: number
  teamName: string
  playerId?: string
  playerName?: string
}

function displayedEventType(eventType: string): EventType | null {
  if (
    eventType === 'pass' ||
    eventType === 'shot' ||
    eventType === 'dribble' ||
    eventType === 'tackle'
  ) {
    return eventType
  }
  return eventType === 'own_goal' ? 'shot' : null
}

const EVENT_TYPES: EventType[] = ['pass', 'shot', 'dribble', 'tackle']

/** Where the four main kinds of event start, both teams as in the match. */
export function EventOverview({
  data,
  events: included,
  visible: visibleEvents,
  onVisible,
  onPasses,
}: {
  data: ProviderAnalysisData | null
  /** The events of the chosen team, time and annotations. */
  events: ProviderAnalysisEvent[]
  visible: Record<EventType, boolean>
  onVisible: (visible: Record<EventType, boolean>) => void
  onPasses: () => void
}) {
  const { t } = useTranslation()
  const [hoveredEvent, setHoveredEvent] = useState<{
    event: ParsedEvent
    x: number
    y: number
  } | null>(null)

  const events: ParsedEvent[] = []
  const counts = { pass: 0, shot: 0, dribble: 0, tackle: 0 }
  let unplaced = 0
  for (const event of included) {
    const type = displayedEventType(event.eventType)
    if (!type) continue
    if (event.x === null || event.y === null) {
      unplaced++
      continue
    }
    counts[type]++
    const teamId = event.teamSide ?? event.teamId ?? 'Unknown'
    events.push({
      id: event.eventId,
      clock: matchClock(
        event.timestamp,
        event.periodId,
        data?.periodStarts ?? []
      ),
      type,
      x: event.x,
      y: event.y,
      teamName: providerTeamLabel(data, teamId),
      playerId: event.playerId ?? undefined,
      playerName: event.playerId
        ? providerPlayerLabel(data, event.playerId)
        : undefined,
    })
  }

  const toggleVisibility = (type: EventType) => {
    onVisible({ ...visibleEvents, [type]: !visibleEvents[type] })
  }

  const handleMouseEnter = (
    event: ParsedEvent,
    evt: React.MouseEvent<SVGCircleElement>
  ) => {
    const svg = evt.currentTarget.ownerSVGElement
    if (!svg) return
    const rect = svg.getBoundingClientRect()
    const x = evt.clientX - rect.left
    const y = evt.clientY - rect.top
    setHoveredEvent({ event, x, y })
  }

  const handleMouseLeave = () => {
    setHoveredEvent(null)
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Event Counts / Frequency Row */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-4 px-1">
        {EVENT_TYPES.map(type => (
          <div
            key={type}
            className="bg-panel/20 border border-border p-2.5 rounded-lg flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2">
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{ backgroundColor: EVENT_COLORS[type] }}
              />
              <span className="text-xs text-muted-foreground capitalize">
                {t(`analysis.eventDistribution.${type}`, type)}
              </span>
            </div>
            <span className="text-sm font-semibold font-mono text-foreground">
              {counts[type]}
            </span>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs">
        <span className="text-muted-foreground">
          {unplaced > 0 && t('analysis.explorer.unplaced', { n: unplaced })}
        </span>
        <Button
          variant="outline"
          size="sm"
          className="h-7 text-xs"
          disabled={!included.some(event => event.eventType === 'pass')}
          onClick={onPasses}
        >
          {t('analysis.explorer.passes')}
        </Button>
      </div>

      {/* Schematic Pitch Container */}
      <div className="relative border border-border rounded-lg p-3 bg-workspace flex items-center justify-center overflow-hidden">
        <div className="w-full aspect-[105/68] max-h-[420px]">
          <svg
            viewBox="-57 -38 114 76"
            className="w-full h-full select-none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <PitchMarkings />

            {/* Event Scatter Dots */}
            {events.map(e => {
              if (!visibleEvents[e.type]) return null
              const isHovered = hoveredEvent?.event.id === e.id
              return (
                <circle
                  key={e.id}
                  cx={e.x}
                  cy={-e.y} // Invert Y coordinate
                  r={isHovered ? 1.6 : 0.95}
                  fill={EVENT_COLORS[e.type]}
                  className="transition-all duration-150 cursor-pointer"
                  onMouseEnter={evt => handleMouseEnter(e, evt)}
                  onMouseLeave={handleMouseLeave}
                />
              )
            })}
          </svg>
        </div>

        {hoveredEvent && (
          <div
            className="absolute bg-workspace/95 border border-border text-foreground text-xs px-2.5 py-1.5 rounded-lg shadow-xl pointer-events-none z-50 flex flex-col gap-0.5"
            style={{
              left: `${hoveredEvent.x + 12}px`,
              top: `${hoveredEvent.y - 12}px`,
              transform: 'translate(0, -50%)',
            }}
          >
            <div className="font-semibold flex items-center gap-1.5">
              <span
                className="w-2 h-2 rounded-full"
                style={{
                  backgroundColor: EVENT_COLORS[hoveredEvent.event.type],
                }}
              />
              <span className="capitalize">
                {t(
                  `analysis.eventDistribution.${hoveredEvent.event.type}`,
                  hoveredEvent.event.type
                )}
              </span>
            </div>
            <div>
              <span className="text-foreground-subtle">
                {t('analysis.eventDistribution.team', 'Team')}:
              </span>{' '}
              <span className="font-medium text-foreground">
                {hoveredEvent.event.teamName}
              </span>
            </div>
            {hoveredEvent.event.playerId && (
              <div>
                <span className="text-foreground-subtle">
                  {t('analysis.eventDistribution.player', 'Player')}:
                </span>{' '}
                <span className="font-medium text-foreground">
                  {hoveredEvent.event.playerName ?? hoveredEvent.event.playerId}
                </span>
              </div>
            )}
            <div className="font-mono flex gap-3 text-[10px] text-muted-foreground mt-1 pt-1 border-t border-border">
              <span>
                {t('analysis.eventDistribution.time', 'Time')}:{' '}
                {hoveredEvent.event.clock}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Interactive Legends below Pitch */}
      <div className="flex flex-wrap items-center justify-center gap-x-8 gap-y-3 py-2">
        {EVENT_TYPES.map(type => {
          const active = visibleEvents[type]
          return (
            <button
              key={type}
              onClick={() => toggleVisibility(type)}
              className="flex items-center gap-2 cursor-pointer focus:outline-none group select-none transition-colors"
            >
              <span
                className={`w-3 h-3 rounded-full transition-all duration-150 border border-white/10 ${
                  active ? 'scale-100 opacity-100' : 'scale-90 opacity-30'
                }`}
                style={{ backgroundColor: EVENT_COLORS[type] }}
              />
              <span
                className={`text-xs capitalize font-medium transition-colors duration-150 ${
                  active
                    ? 'text-foreground group-hover:text-foreground'
                    : 'text-foreground-subtle group-hover:text-foreground-subtle'
                }`}
              >
                {t(`analysis.eventDistribution.${type}`, type)}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
