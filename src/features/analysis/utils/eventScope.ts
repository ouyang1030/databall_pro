import type {
  Annotation,
  ProviderAnalysisData,
  ProviderAnalysisEvent,
  TeamSide,
} from '@/lib/bindings'
import { fifaKindOf } from '@/features/annotation/utils/fifaRows'
import {
  hasHalves,
  timeWindow,
  type PeriodStarts,
} from '@/features/timeline/utils/matchTime'
import {
  matchesTimelineFilter,
  type TimelineFilter,
  type TimelineSource,
} from '@/features/timeline/utils/timelineFilter'
import { inTimeRanges, mergedRanges, type TimeRange } from './analysisRanges'
import type { Moment } from './stats'

/** Whose annotations give an event its context: its own team's, its
 *  opponent's, or anyone's. */
export type Relation = 'own' | 'opponent' | 'both'
export const RELATIONS: Relation[] = ['own', 'opponent', 'both']

/** What a pinned side of the comparison keeps. */
export interface EventConditions {
  filter: TimelineFilter
  /** The sources the filter shows. */
  sources: TimelineSource[]
  /** Only the times of the annotations passing the filter. */
  annotated: boolean
  relation: Relation
}

export interface DataClock {
  /** The data time of a video frame; NaN without a mapping. */
  at: (frame: number) => number
  starts: PeriodStarts
  ends: number[]
}

/** Only a chosen code or qualifier says which annotations are meant. */
export function choosesAnnotations(filter: TimelineFilter): boolean {
  return filter.codes.length + filter.qualifiers.length > 0
}

/**
 * Which side an event belongs to, or `null` when the dataset never attributed
 * one. `teamSide` is `provider_teams.side` already resolved by the analysis
 * query, so it answers first; the raw team id is consulted only for events
 * naming a team the roster does not list.
 *
 * Unattributed events must stay `null` rather than fall into a side: bucketing
 * them as away is what made a CSV import — whose events carried no team at all —
 * report every event as the away team's and zero for home.
 */
export function eventSide(
  event: Pick<ProviderAnalysisEvent, 'teamSide' | 'teamId'>,
  teams: ProviderAnalysisData['teams']
): TeamSide | null {
  for (const candidate of [event.teamSide, event.teamId]) {
    if (!candidate) continue
    const roster = teams.find(
      team =>
        team.teamId === candidate ||
        team.side.toLowerCase() === candidate.toLowerCase()
    )
    const side = (roster?.side ?? candidate).trim().toLowerCase()
    if (side === 'home' || side === 'away') return side
  }
  return null
}

function relates(
  team: TeamSide | null,
  side: TeamSide | null,
  relation: Relation
): boolean {
  // An event of no team has no opponent, and no team's annotation is its own.
  if (side === null) return team === null && relation !== 'opponent'
  if (relation === 'both') return true
  if (relation === 'own') return team === null || team === side
  return team !== null && team !== side
}

function seconds(ranges: TimeRange[], within: TimeRange[]): number {
  let total = 0
  for (const [start, end] of ranges)
    for (const [from, to] of within)
      total += Math.max(0, Math.min(end, to) - Math.max(start, from))
  return total
}

/** The events the conditions let through, by team and time. */
export function eventScope(
  conditions: EventConditions,
  annotations: Annotation[],
  { at, starts, ends }: DataClock
) {
  const { filter, sources, annotated, relation } = conditions
  const window = timeWindow(starts, filter.time) ?? [-Infinity, Infinity]
  const sides: (TeamSide | null)[] = filter.team
    ? [filter.team]
    : ['home', 'away', null]
  const isMeant = (annotation: Annotation, by: Relation) =>
    sides.some(side => relates(annotation.team, side, by))

  const clips: { annotation: Annotation; range: TimeRange }[] = []
  let skipped = 0
  if (choosesAnnotations(filter))
    for (const annotation of annotations) {
      if (
        !sources.includes(fifaKindOf(annotation)) ||
        !matchesTimelineFilter(annotation, filter)
      )
        continue
      const { startFrame, endFrame } = annotation
      if (endFrame === null || endFrame <= startFrame) {
        if (isMeant(annotation, relation)) skipped++
        continue
      }
      const range: TimeRange = [
        Math.max(window[0], at(startFrame)),
        Math.min(window[1], at(endFrame)),
      ]
      if (range[0] < range[1]) clips.push({ annotation, range })
    }

  const clipsOf = (side: TeamSide | null) =>
    clips.filter(({ annotation }) => relates(annotation.team, side, relation))
  const ranges = new Map(
    sides.map(side => [
      side,
      annotated
        ? mergedRanges(clipsOf(side).map(({ range }) => [...range]))
        : [window],
    ])
  )
  // A period's last frame ends it, so half-time is nobody's time.
  const playing = starts.map(
    ([, start], i): TimeRange => [start, ends[i] ?? start]
  )
  // Of both teams, the time that counts for either.
  const covered = seconds(
    annotated
      ? mergedRanges([...ranges.values()].flat().map(range => [...range]))
      : [window],
    playing
  )

  return {
    includes: (side: TeamSide | null, time: number) =>
      inTimeRanges(ranges.get(side) ?? [], time),
    /** The matching annotations an event lies in. */
    clipsAt: (side: TeamSide | null, time: number) =>
      annotated
        ? clipsOf(side)
            .filter(({ range }) => time >= range[0] && time < range[1])
            .map(({ annotation }) => annotation)
        : [],
    /** How many annotations each relation takes. */
    counts: Object.fromEntries(
      RELATIONS.map(by => [
        by,
        clips.filter(({ annotation }) => isMeant(annotation, by)).length,
      ])
    ) as Record<Relation, number>,
    /** Points and unfinished annotations, which cover no time. */
    skipped,
    /** The playing time covered; null when the data names no periods. */
    seconds: covered > 0 ? covered : null,
  }
}

/** First minute and length of every period. */
export const PERIODS = [
  [0, 45],
  [45, 45],
  [90, 15],
  [105, 15],
] as const

const pad = (value: number) => String(value).padStart(2, '0')

/** `08:42`, `45+1:10`: the match clock, or the data's own without halves. */
export function matchClock(
  time: number,
  period: number,
  starts: PeriodStarts
): string {
  const start = starts.find(([id]) => id === period)?.[1]
  const known = hasHalves(starts) && start !== undefined
  // The difference can fall just short of a whole second.
  const ms = Math.round((known ? time - start : time) * 1000)
  const elapsed = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(elapsed / 60)
  const rest = pad(elapsed % 60)
  const [base, length] = (known && PERIODS[period - 1]) || [0, Infinity]
  return minutes >= length
    ? `${base + length}+${minutes - length}:${rest}`
    : `${pad(base + minutes)}:${rest}`
}

/** An event's place in the video; its preview stays inside its period. */
export function eventMoment(
  time: number,
  period: number,
  { starts, ends }: Pick<DataClock, 'starts' | 'ends'>,
  toVideo: ((time: number) => number) | null
): Pick<Moment, 'start' | 'end' | 'clock' | 'bounds'> {
  const at = toVideo ? toVideo(time) : NaN
  const i = starts.findIndex(([id]) => id === period)
  const from = starts[i]?.[1]
  const to = ends[i]
  return {
    start: at,
    end: at,
    clock: matchClock(time, period, starts),
    bounds:
      toVideo && from !== undefined && to !== undefined && from < to
        ? [toVideo(from), toVideo(to)]
        : undefined,
  }
}
