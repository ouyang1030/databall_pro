import type {
  FifaRowKind,
  FifaTeamSide,
  FifaTimelineSummary,
  TeamSide,
} from '@/lib/bindings'

/** The import dialog's choice of FIFA timeline rows. */
export interface FifaTimelineChoice {
  /** The chosen timeline; null imports none. */
  path: string | null
  kinds: FifaRowKind[]
  /** The chosen team codes. */
  teams: string[]
  /** Each team code's side: the roster's, or the user's; null asks. */
  sides: Record<string, TeamSide | null>
}

/** A choice that imports something. */
export interface FifaTimelineRequest {
  path: string
  kinds: FifaRowKind[]
  teams: FifaTeamSide[]
}

// In the Timeline filter's order.
export const FIFA_ROW_KINDS: FifaRowKind[] = ['phase', 'event', 'player']

/** The sides the preflight found for a timeline's team codes. */
export function timelineSides(
  timeline: FifaTimelineSummary
): Record<string, TeamSide | null> {
  return Object.fromEntries(timeline.teams.map(team => [team.code, team.side]))
}

/**
 * All rows of the timeline with the most attributes (full over lite); none
 * while the video is unsynchronized, since placement goes through the sync.
 */
export function defaultTimelineChoice(
  timelines: FifaTimelineSummary[],
  synchronized: boolean
): FifaTimelineChoice | null {
  const fullest = timelines.reduce<FifaTimelineSummary | null>(
    (best, timeline) =>
      !best || timeline.attributeCount > best.attributeCount ? timeline : best,
    null
  )
  if (!fullest) return null
  return {
    path: synchronized ? fullest.path : null,
    kinds: [...FIFA_ROW_KINDS],
    teams: fullest.teams.map(team => team.code),
    sides: timelineSides(fullest),
  }
}

/** Annotations imported by kind; rows without a team code always count. */
export function choiceCounts(
  timeline: FifaTimelineSummary,
  teams: string[]
): Record<FifaRowKind, number> {
  const counts: Record<FifaRowKind, number> = { phase: 0, player: 0, event: 0 }
  for (const count of timeline.counts) {
    if (count.team === null || teams.includes(count.team))
      counts[count.kind] += count.annotations
  }
  return counts
}

/** The chosen team codes without a side: the import waits for them. */
export function undecidedTeams(
  timelines: FifaTimelineSummary[],
  choice: FifaTimelineChoice | null
): string[] {
  const timeline = timelines.find(t => t.path === choice?.path)
  if (!choice || !timeline) return []
  return choice.teams.filter(code => !choice.sides[code])
}

/** The import a choice asks for; null when it would import nothing or a
 *  chosen team code has no side. */
export function timelineRequest(
  timelines: FifaTimelineSummary[],
  choice: FifaTimelineChoice | null
): FifaTimelineRequest | null {
  const timeline = timelines.find(t => t.path === choice?.path)
  if (!choice || !timeline || undecidedTeams(timelines, choice).length > 0)
    return null
  const counts = choiceCounts(timeline, choice.teams)
  const total = choice.kinds.reduce((sum, kind) => sum + counts[kind], 0)
  const teams = choice.teams.flatMap(code => {
    const side = choice.sides[code]
    return side ? [{ code, side }] : []
  })
  return total > 0 ? { path: timeline.path, kinds: choice.kinds, teams } : null
}
