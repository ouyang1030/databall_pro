import { useState, useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Target, AlertCircle, Loader2 } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { commands, type TrackingFrame } from '@/shared/types'
import { useAnnotationTimeFilter } from '../hooks/useAnnotationTimeFilter'
import { AnnotationFilterSelects } from './AnnotationFilterSelects'
import { findEventInFrame, type EventType } from '../utils/eventAttribution'
import { providerPlayerLabel, providerTeamLabel } from '../utils/providerLabels'

interface EventDistributionDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** Stable empty list so memo deps keep a constant identity while loading. */
const EMPTY_FRAMES: TrackingFrame[] = []

const EVENT_COLORS: Record<EventType, string> = {
  pass: '#3B82F6', // Blue 500
  shot: '#EF4444', // Red 500
  dribble: '#EAB308', // Yellow 500
  tackle: '#22C55E', // Green 500
}

interface ParsedEvent {
  id: string
  frameId: number
  timestamp: number
  type: EventType
  x: number
  y: number
  teamId: string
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

function formatTimecode(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  const mStr = m.toString().padStart(2, '0')
  const sStr = s.toString().padStart(2, '0')
  return `${mStr}:${sStr}`
}

export function EventDistributionDialog({
  open,
  onOpenChange,
}: EventDistributionDialogProps) {
  const { t } = useTranslation()

  // Store data
  const trackedPlayers = useTrackingStore(state => state.trackedPlayers)
  const hasData = useTrackingStore(state => state.hasData)
  const isLoading = useTrackingStore(state => state.isLoading)
  const providerAnalysis = useTrackingStore(state => state.providerAnalysis)

  // Filters
  const [teamFilter, setTeamFilter] = useState<'all' | 'home' | 'away'>('all')
  const annotationFilter = useAnnotationTimeFilter()
  const { computeTimeRanges, resetFilters } = annotationFilter

  // Pre-provider CSV projects keep their events as frame attributes. Those
  // frames are sparse, so they are fetched on demand instead of requiring the
  // whole match to be resident; native datasets return an empty list and use
  // `providerAnalysis.events` below.
  const [legacyCache, setLegacyCache] = useState<{
    loaded: boolean
    frames: TrackingFrame[]
  }>({ loaded: false, frames: EMPTY_FRAMES })
  const legacyEventFrames = providerAnalysis ? EMPTY_FRAMES : legacyCache.frames
  const isLegacyLoading = open && !providerAnalysis && !legacyCache.loaded

  useEffect(() => {
    if (!open || providerAnalysis) return
    const projectId = useProjectStore.getState().currentProject?.id
    if (!projectId) return
    let cancelled = false
    void commands.loadLegacyEventFrames(projectId).then(result => {
      if (cancelled) return
      setLegacyCache({
        loaded: true,
        frames: result.status === 'ok' ? result.data : EMPTY_FRAMES,
      })
    })
    return () => {
      cancelled = true
    }
  }, [open, providerAnalysis])

  // Legend toggles
  const [visibleEvents, setVisibleEvents] = useState<
    Record<EventType, boolean>
  >({
    pass: true,
    shot: true,
    dribble: true,
    tackle: true,
  })

  // Tooltip hover state
  const [hoveredEvent, setHoveredEvent] = useState<{
    event: ParsedEvent
    x: number
    y: number
  } | null>(null)

  // Derive unique team IDs from the dataset roster rather than resident frames.
  const teamIds = useMemo(
    () => [...new Set(trackedPlayers.map(player => player.teamId))].sort(),
    [trackedPlayers]
  )

  const homeTeam = useMemo(() => {
    return (
      teamIds.find(id => id.toLowerCase().includes('home') || id === '0') ??
      teamIds[0] ??
      'Home'
    )
  }, [teamIds])

  const awayTeam = useMemo(() => {
    return (
      teamIds.find(id => id.toLowerCase().includes('away') || id === '1') ??
      teamIds[1] ??
      'Away'
    )
  }, [teamIds])
  const homeTeamName = providerTeamLabel(providerAnalysis, homeTeam)
  const awayTeamName = providerTeamLabel(providerAnalysis, awayTeam)

  // Reset filters and local state when dialog closes
  useEffect(() => {
    if (!open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setTeamFilter('all')
      setHoveredEvent(null)
      setVisibleEvents({
        pass: true,
        shot: true,
        dribble: true,
        tackle: true,
      })
      resetFilters()
    }
  }, [open, resetFilters])

  // Pre-calculate event and player attribute keys once to optimize performance on large datasets
  const schema = useMemo(() => {
    if (legacyEventFrames.length === 0) return null
    const firstFrame = legacyEventFrames[0]
    if (!firstFrame) return null
    const frameObj = firstFrame as unknown as Record<string, unknown>

    let eventKey: string | null = null

    // 1. Check direct properties for event columns (case-insensitive)
    for (const key of Object.keys(frameObj)) {
      const lowerKey = key.toLowerCase()
      if (
        lowerKey === 'databallpy_event' ||
        lowerKey === 'event' ||
        lowerKey.includes('databallpy_event')
      ) {
        eventKey = key
        break
      }
    }

    // Fallback: Check all other properties (except standard ones) for event values
    if (!eventKey) {
      const ignoreKeys = [
        'frameid',
        'timestamp',
        'players',
        'ball',
        'source',
        'id',
      ]
      for (const key of Object.keys(frameObj)) {
        if (ignoreKeys.includes(key.toLowerCase())) continue
        eventKey = key
        break
      }
    }

    const playerAttrKeys: string[] = []
    const otherAttrKeys: string[] = []

    if (eventKey) {
      for (const key of Object.keys(frameObj)) {
        if (key === eventKey) continue
        const lowerKey = key.toLowerCase()
        if (
          lowerKey.includes('player') ||
          lowerKey.includes('actor') ||
          lowerKey.includes('jersey') ||
          lowerKey.includes('num')
        ) {
          playerAttrKeys.push(key)
        } else {
          const ignoreKeys = [
            'frameid',
            'timestamp',
            'players',
            'ball',
            'source',
            'id',
          ]
          if (!ignoreKeys.includes(lowerKey)) {
            otherAttrKeys.push(key)
          }
        }
      }
    }

    return { eventKey, playerAttrKeys, otherAttrKeys }
  }, [legacyEventFrames])

  // Extract all event points from frames within scope
  const events = useMemo(() => {
    if (!hasData) return []
    const timeRanges = computeTimeRanges()

    if (providerAnalysis) {
      return providerAnalysis.events.flatMap(event => {
        const type = displayedEventType(event.eventType)
        if (!type) return []
        if (
          timeRanges &&
          !timeRanges.some(
            ([start, end]) => event.timestamp >= start && event.timestamp <= end
          )
        ) {
          return []
        }
        const teamId = event.teamSide ?? event.teamId ?? 'Unknown'
        return [
          {
            id: event.eventId,
            frameId: event.frameId ?? -1,
            timestamp: event.timestamp,
            type,
            x: event.x,
            y: event.y,
            teamId,
            teamName: providerTeamLabel(providerAnalysis, teamId),
            playerId: event.playerId ?? undefined,
            playerName: event.playerId
              ? providerPlayerLabel(providerAnalysis, event.playerId)
              : undefined,
          },
        ]
      })
    }

    if (!schema) return []
    const list: ParsedEvent[] = []
    const { eventKey, playerAttrKeys, otherAttrKeys } = schema

    for (const f of legacyEventFrames) {
      if (timeRanges) {
        const inRange = timeRanges.some(
          ([start, end]) => f.timestamp >= start && f.timestamp <= end
        )
        if (!inRange) continue
      }

      const eventData = findEventInFrame(
        f,
        eventKey,
        playerAttrKeys,
        otherAttrKeys
      )
      if (eventData) {
        list.push({
          id: `${f.frameId}_${eventData.type}_${eventData.teamId}`,
          frameId: f.frameId,
          timestamp: f.timestamp,
          type: eventData.type,
          x: eventData.x,
          y: eventData.y,
          teamId: eventData.teamId,
          teamName: eventData.teamId,
          playerId: eventData.playerId,
          playerName: eventData.playerId,
        })
      }
    }
    return list
  }, [legacyEventFrames, hasData, computeTimeRanges, schema, providerAnalysis])

  // Filter events by team
  const filteredEvents = useMemo(() => {
    return events.filter(e => {
      if (teamFilter === 'all') return true
      if (teamFilter === 'home') return e.teamId === homeTeam
      if (teamFilter === 'away') return e.teamId === awayTeam
      return true
    })
  }, [events, teamFilter, homeTeam, awayTeam])

  // Calculate event frequencies
  const counts = useMemo(() => {
    const c = { pass: 0, shot: 0, dribble: 0, tackle: 0 }
    for (const e of filteredEvents) {
      if (e.type in c) {
        c[e.type]++
      }
    }
    return c
  }, [filteredEvents])

  const toggleVisibility = (type: EventType) => {
    setVisibleEvents(prev => ({
      ...prev,
      [type]: !prev[type],
    }))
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[850px] max-h-[90vh] overflow-y-auto flex flex-col bg-workspace border-border text-foreground">
        <DialogHeader>
          <div className="flex items-center justify-between">
            <DialogTitle className="flex items-center gap-2">
              <Target className="h-5 w-5 text-muted-foreground" />
              {t('analysis.eventDistribution.title', 'Event Distribution')}
            </DialogTitle>
          </div>
          <DialogDescription className="text-muted-foreground text-xs mt-1">
            {t(
              'analysis.eventDistribution.description',
              'Visualize the spatial distribution and frequency counts of primary tracking events across teams.'
            )}
          </DialogDescription>
        </DialogHeader>

        {isLoading || isLegacyLoading ? (
          <div className="flex flex-col items-center justify-center py-20 text-muted-foreground gap-2">
            <Loader2 className="h-6 w-6 animate-spin" />
            <span>
              {t(
                'analysis.eventDistribution.loading',
                'Loading tracking events...'
              )}
            </span>
          </div>
        ) : !hasData ? (
          <div className="flex items-center gap-2 text-muted-foreground py-16 justify-center border border-dashed border-border rounded-lg">
            <AlertCircle className="h-5 w-5 text-foreground-subtle" />
            <span>
              {t(
                'analysis.eventDistribution.noData',
                'Import tracking data to view event distribution.'
              )}
            </span>
          </div>
        ) : (
          <div className="flex-1 flex flex-col gap-6 mt-2">
            {/* Top Toolbar / Filters */}
            <div className="grid grid-cols-4 gap-3 bg-panel/40 p-3 rounded-lg border border-border">
              <div className="space-y-1">
                <Label className="text-xs text-foreground-subtle">
                  {t('analysis.eventDistribution.team', 'Team')}
                </Label>
                <Select
                  value={teamFilter}
                  onValueChange={v =>
                    setTeamFilter(v as 'all' | 'home' | 'away')
                  }
                >
                  <SelectTrigger className="h-8 text-xs bg-panel border-border">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-panel border-border text-foreground">
                    <SelectItem value="all">
                      {t('analysis.eventDistribution.allTeams', 'All Teams')}
                    </SelectItem>
                    <SelectItem value="home">{homeTeamName}</SelectItem>
                    <SelectItem value="away">{awayTeamName}</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <AnnotationFilterSelects {...annotationFilter} />
            </div>

            {/* Event Counts / Frequency Row */}
            <div className="grid grid-cols-4 gap-4 px-1">
              {(['pass', 'shot', 'dribble', 'tackle'] as EventType[]).map(
                type => (
                  <div
                    key={type}
                    className="bg-panel/20 border border-border p-2.5 rounded-lg flex items-center justify-between"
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
                )
              )}
            </div>

            {/* Schematic Pitch Container */}
            <div className="relative border border-border rounded-lg p-3 bg-workspace flex items-center justify-center overflow-hidden">
              <div className="w-full aspect-[105/68] max-h-[420px]">
                <svg
                  viewBox="-57 -38 114 76"
                  className="w-full h-full select-none"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  {/* Outer Grass Area */}
                  <rect
                    x="-56"
                    y="-36"
                    width="112"
                    height="72"
                    rx="1.5"
                    fill="#18181b"
                    stroke="#27272a"
                    strokeWidth="0.3"
                  />

                  {/* Main Pitch Boundary */}
                  <rect
                    x="-52.5"
                    y="-34"
                    width="105"
                    height="68"
                    fill="#18181b"
                    stroke="#52525b"
                    strokeWidth="0.5"
                  />

                  {/* Center Line */}
                  <line
                    x1="0"
                    y1="-34"
                    x2="0"
                    y2="34"
                    stroke="#52525b"
                    strokeWidth="0.5"
                  />

                  {/* Center Circle */}
                  <circle
                    cx="0"
                    cy="0"
                    r="9.15"
                    fill="none"
                    stroke="#52525b"
                    strokeWidth="0.5"
                  />
                  <circle cx="0" cy="0" r="0.35" fill="#52525b" />

                  {/* Penalty Areas */}
                  <rect
                    x="-52.5"
                    y="-20.16"
                    width="16.5"
                    height="40.32"
                    fill="none"
                    stroke="#52525b"
                    strokeWidth="0.5"
                  />
                  <rect
                    x="36"
                    y="-20.16"
                    width="16.5"
                    height="40.32"
                    fill="none"
                    stroke="#52525b"
                    strokeWidth="0.5"
                  />

                  {/* Goal Areas */}
                  <rect
                    x="-52.5"
                    y="-9.16"
                    width="5.5"
                    height="18.32"
                    fill="none"
                    stroke="#52525b"
                    strokeWidth="0.5"
                  />
                  <rect
                    x="47"
                    y="-9.16"
                    width="5.5"
                    height="18.32"
                    fill="none"
                    stroke="#52525b"
                    strokeWidth="0.5"
                  />

                  {/* Penalty Spots */}
                  <circle cx="-41.5" cy="0" r="0.35" fill="#52525b" />
                  <circle cx="41.5" cy="0" r="0.35" fill="#52525b" />

                  {/* Penalty Arcs */}
                  <path
                    d="M -36.0 -7.31 A 9.15 9.15 0 0 1 -36.0 7.31"
                    fill="none"
                    stroke="#52525b"
                    strokeWidth="0.5"
                  />
                  <path
                    d="M 36.0 -7.31 A 9.15 9.15 0 0 0 36.0 7.31"
                    fill="none"
                    stroke="#52525b"
                    strokeWidth="0.5"
                  />

                  {/* Goal Nets (Dashed) */}
                  <rect
                    x="-54.5"
                    y="-3.66"
                    width="2"
                    height="7.32"
                    fill="none"
                    stroke="#3f3f46"
                    strokeWidth="0.4"
                    strokeDasharray="0.6,0.6"
                  />
                  <rect
                    x="52.5"
                    y="-3.66"
                    width="2"
                    height="7.32"
                    fill="none"
                    stroke="#3f3f46"
                    strokeWidth="0.4"
                    strokeDasharray="0.6,0.6"
                  />

                  {/* Event Scatter Dots */}
                  {filteredEvents.map(e => {
                    if (!visibleEvents[e.type]) return null
                    const isHovered = hoveredEvent?.event.id === e.id
                    return (
                      <circle
                        key={e.id}
                        cx={e.x}
                        cy={-e.y} // Invert Y coordinate
                        r={isHovered ? 1.6 : 0.95}
                        fill={EVENT_COLORS[e.type]}
                        stroke="#ffffff"
                        strokeWidth={isHovered ? 0.35 : 0.15}
                        className="transition-all duration-150 cursor-pointer"
                        onMouseEnter={evt => handleMouseEnter(e, evt)}
                        onMouseLeave={handleMouseLeave}
                      />
                    )
                  })}
                </svg>
              </div>

              {/* Custom Hover Tooltip */}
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
                        {hoveredEvent.event.playerName ??
                          hoveredEvent.event.playerId}
                      </span>
                    </div>
                  )}
                  <div className="font-mono flex gap-3 text-[10px] text-muted-foreground mt-1 pt-1 border-t border-border">
                    <span>
                      {t('analysis.eventDistribution.time', 'Time')}:{' '}
                      {formatTimecode(hoveredEvent.event.timestamp)}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Interactive Legends below Pitch */}
            <div className="flex items-center justify-center gap-8 py-2">
              {(['pass', 'shot', 'dribble', 'tackle'] as EventType[]).map(
                type => {
                  const active = visibleEvents[type]
                  return (
                    <button
                      key={type}
                      onClick={() => toggleVisibility(type)}
                      className="flex items-center gap-2 cursor-pointer focus:outline-none group select-none transition-colors"
                    >
                      <span
                        className={`w-3 h-3 rounded-full transition-all duration-150 border border-white/10 ${
                          active
                            ? 'scale-100 opacity-100'
                            : 'scale-90 opacity-30'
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
                }
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
