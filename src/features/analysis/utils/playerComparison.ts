import type { TFunction } from 'i18next'
import {
  teamLabel,
  teamNamesOf,
} from '@/features/annotation/utils/annotationTeam'
import { filterParts, sourceName } from '@/features/timeline/utils/filterText'
import { timeLabel, type TimeScope } from '@/features/timeline/utils/matchTime'
import {
  NO_FILTER,
  type CodeChoice,
} from '@/features/timeline/utils/timelineFilter'
import type {
  ProviderAnalysisData,
  TeamSide,
  TrackedPlayer,
} from '@/lib/bindings'
import type { PlayerConditions } from './playerScopes'
import { providerPlayerLabel, providerTeamLabel } from './providerLabels'

/** What counts on one side of a comparison: a time of the match and in it the
 *  annotations of one code, those of the project's filter, or all of it. */
export interface Period {
  time: TimeScope
  only: CodeChoice | 'filter' | null
}

export interface Player {
  /** Team and player: a number, a name or an ID alone may occur twice. */
  key: string
  playerId: string
  teamId: string
  side: TeamSide | null
  /** With the ID, where a team-mate has the same name and number. */
  name: string
  jersey: number | null
  /** The other team has this ID too, and the analysis goes by the ID alone. */
  isAmbiguous: boolean
}

/** Team by team, home first, in the order of the shirts, then of the names. */
export function playerList(
  tracked: TrackedPlayer[],
  analysis: ProviderAnalysisData | null,
  language?: string
): Player[] {
  const rank = (side: TeamSide | null) =>
    side === 'home' ? 0 : side === 'away' ? 1 : 2
  const players = tracked.map(({ playerId, teamId, side }) => ({
    key: `${teamId}__${playerId}`,
    playerId,
    teamId,
    side,
    name: providerPlayerLabel(analysis, playerId),
    jersey:
      analysis?.players.find(p => p.playerId === playerId)?.jersey ?? null,
    isAmbiguous: tracked.some(
      of => of.playerId === playerId && of.teamId !== teamId
    ),
  }))
  const isTwin = (a: Player, b: Player) =>
    a !== b &&
    a.teamId === b.teamId &&
    a.name === b.name &&
    a.jersey === b.jersey
  return players
    .map(p =>
      players.some(of => isTwin(p, of))
        ? { ...p, name: `${p.name} (${p.playerId})` }
        : p
    )
    .sort(
      (a, b) =>
        rank(a.side) - rank(b.side) ||
        a.teamId.localeCompare(b.teamId) ||
        (a.jersey ?? Infinity) - (b.jersey ?? Infinity) ||
        a.name.localeCompare(b.name, language, { numeric: true })
    )
}

const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()

/** Every word typed begins the number or is in the name, accents aside. */
export function matchesPlayer(
  { jersey, name }: Pick<Player, 'jersey' | 'name'>,
  query: string
): boolean {
  return plain(query)
    .split(/\s+/)
    .every(
      word =>
        plain(name).includes(word) || String(jersey ?? '').startsWith(word)
    )
}

export const numberedName = ({ jersey, name }: Player) =>
  jersey === null ? name : `${jersey} ${name}`

export function playerTeam(
  { side, teamId }: Pick<Player, 'side' | 'teamId'>,
  analysis: ProviderAnalysisData | null,
  t: TFunction
): string {
  return side
    ? teamLabel(t, side, teamNamesOf(analysis))
    : providerTeamLabel(analysis, teamId) || t('analysis.metrics.unknownTeam')
}

/** Two players' names, with the number and the team where they need them. */
export function playerNames(
  a: Player,
  b: Player,
  teamOf: (player: Player) => string
): [string, string] {
  const full = (of: Player) => `${teamOf(of)} ${numberedName(of)}`
  const short = [(of: Player) => of.name, numberedName].find(
    form => form(a) !== form(b)
  )
  return [(short ?? full)(a), (short ?? full)(b)]
}

/** Second − first, where both were measured. */
export function difference(
  first: number | null | undefined,
  second: number | null | undefined
): number | null {
  return typeof first === 'number' && typeof second === 'number'
    ? second - first
    : null
}

/** The side that is ahead in every measure, the higher the better: 0 for the
 *  first, 1 for the second. */
export function better(
  first: number[] | null | undefined,
  second: number[] | null | undefined
): 0 | 1 | null {
  if (!first || !second) return null
  const apart = first.map((value, i) => value - (second[i] ?? NaN))
  if (apart.every(by => by > 0)) return 0
  if (apart.every(by => by < 0)) return 1
  return null
}

/** Two sides with another value in one place. They stay two: the value of the
 *  other side makes them change places. */
export function replaced<T>(
  [a, b]: [T, T],
  at: 0 | 1,
  value: T,
  isSame: (x: T, y: T) => boolean = Object.is
): [T, T] {
  return at === 0
    ? [value, isSame(value, b) ? a : b]
    : [isSame(value, a) ? b : a, value]
}

export function timeText(time: TimeScope = 'all', t: TFunction) {
  if (time === 'fh') return t('analysis.compare.firstHalf')
  if (time === 'sh') return t('analysis.compare.secondHalf')
  return timeLabel(time, t)
}

/** The conditions in words, as far as they limit a player's data. */
function conditionParts(
  { filter, sources, annotated, crop }: PlayerConditions,
  side: TeamSide | null,
  analysis: ProviderAnalysisData | null,
  t: TFunction
) {
  const { team, time, codes } = filter
  const tags = annotated
    ? filterParts(
        { ...filter, sources: undefined, team: undefined, time: undefined },
        t
      )
    : []
  return {
    // The own team limits nothing.
    team: {
      key: team && team !== side ? team : '',
      text: team
        ? teamLabel(t, team, teamNamesOf(analysis))
        : t('annotation.team.both'),
    },
    time: { key: time ?? 'all', text: timeText(time, t) },
    tags: {
      key: JSON.stringify(tags.map(({ key }) => key).sort()),
      text: tags.map(({ text }) => text).join(', '),
    },
    // A code counts, and is named, with its own source; others add nothing.
    sources: {
      key: JSON.stringify(
        sources
          .filter(of => !codes.length || codes.some(c => c.source === of))
          .sort()
      ),
      text: codes.length
        ? ''
        : sources.map(source => sourceName(source, t)).join(', '),
    },
    frames: {
      key: String(crop),
      text: crop ? `${t('analysis.player.frames')} ${crop.join('–')}` : '',
    },
  }
}

/** One line for all the conditions; both teams go without saying. */
export function conditionText(
  conditions: PlayerConditions,
  analysis: ProviderAnalysisData | null,
  t: TFunction
): string {
  const { team, time, tags, sources, frames } = conditionParts(
    conditions,
    null,
    analysis,
    t
  )
  return [
    conditions.filter.team && team.text,
    time.text,
    tags.text,
    conditions.annotated && conditions.filter.sources && sources.text,
    frames.text,
  ]
    .filter(Boolean)
    .join(', ')
}

/**
 * Whether two sets of conditions give a player different data, and what to
 * call each: only what sets it apart, the time where nothing else does.
 */
export function compareConditions(
  first: PlayerConditions,
  second: PlayerConditions,
  side: TeamSide | null,
  analysis: ProviderAnalysisData | null,
  t: TFunction
): { isSame: boolean; names: [string, string] } {
  const a = conditionParts(first, side, analysis, t)
  const b = conditionParts(second, side, analysis, t)
  const apart = (['team', 'time', 'tags', 'sources', 'frames'] as const)
    .filter(part => a[part].key !== b[part].key)
    // Where only one goes by annotations, naming them says it.
    .filter(part => part !== 'sources' || (first.annotated && second.annotated))
  const nameOf = (of: typeof a) =>
    apart
      // Beside annotations the full match goes without saying.
      .filter(part => part !== 'time' || of.time.key !== 'all' || !of.tags.text)
      .map(part => of[part].text)
      .filter(Boolean)
      .join(', ') || of.time.text
  return { isSame: apart.length === 0, names: [nameOf(a), nameOf(b)] }
}

/** What the project's filter counts. */
export function livePeriod({ filter, annotated }: PlayerConditions): Period {
  const { time = 'all', codes, qualifiers, hasNotes, openEnded } = filter
  const [code, ...more] = codes
  const isCode =
    code && !more.length && !qualifiers.length && !hasNotes && !openEnded
  return { time, only: !annotated ? null : isCode ? code : 'filter' }
}

/** A side names its own player, so the filter's team does not count. */
export function periodConditions(
  { time, only }: Period,
  live: PlayerConditions
): PlayerConditions {
  const code = only === 'filter' ? null : only
  const isFilter = only === 'filter' && live.annotated
  return {
    filter: {
      ...(isFilter ? live.filter : NO_FILTER),
      ...(code && { codes: [code] }),
      time,
      team: undefined,
    },
    sources: code ? [code.source] : live.sources,
    annotated: isFilter || !!code,
    crop: live.crop,
  }
}

/** A period in words. Beside annotations the full match goes without saying. */
export function periodText(
  period: Period,
  live: PlayerConditions,
  t: TFunction
): string {
  const conditions = periodConditions(period, live)
  const { time, tags } = conditionParts(conditions, null, null, t)
  return [(period.time !== 'all' || !tags.text) && time.text, tags.text]
    .filter(Boolean)
    .join(', ')
}

export const isSamePeriod = (
  a: Period,
  b: Period,
  live: PlayerConditions,
  t: TFunction
) =>
  compareConditions(
    periodConditions(a, live),
    periodConditions(b, live),
    null,
    null,
    t
  ).isSame

/** The two periods compared until others are chosen: the halves, or a part
 *  beside the full match. Null where the data and the annotations have none. */
export function usualPeriods(
  live: Period,
  hasHalves: boolean,
  codes: CodeChoice[]
): [Period, Period] | null {
  const { time, only } = live
  if (hasHalves && ['all', 'fh', 'sh'].includes(time))
    return [
      { time: 'fh', only },
      { time: 'sh', only },
    ]
  if (hasHalves) return [live, { time: 'all', only }]
  const part = only ?? codes[0]
  return part
    ? [
        { time: 'all', only: part },
        { time: 'all', only: null },
      ]
    : null
}
