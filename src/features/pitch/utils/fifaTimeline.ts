import type { FifaRowKind, FifaTimelineSummary } from '@/lib/bindings'

/** What the import dialog imports of a FIFA bundle's coded timelines. */
export interface FifaTimelineChoice {
  /** The chosen timeline; null imports none. */
  path: string | null
  kinds: FifaRowKind[]
  teams: string[]
}

/** A choice that imports something. */
export interface FifaTimelineRequest {
  path: string
  kinds: FifaRowKind[]
  teams: string[]
}

export const FIFA_ROW_KINDS: FifaRowKind[] = ['phase', 'player', 'event']

/**
 * Every row of the timeline with the most label attributes (a full export
 * over a lite one), or none while the video is not synchronized: the import
 * places annotations through the synchronization.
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
    teams: [...fullest.teams],
  }
}

/**
 * Annotations a choice imports, by kind. A row without a team code follows the
 * event rows whatever teams are chosen.
 */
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

/** The import a choice asks for; null when it would import nothing. */
export function timelineRequest(
  timelines: FifaTimelineSummary[],
  choice: FifaTimelineChoice | null
): FifaTimelineRequest | null {
  const timeline = timelines.find(t => t.path === choice?.path)
  if (!choice || !timeline) return null
  const counts = choiceCounts(timeline, choice.teams)
  const total = choice.kinds.reduce((sum, kind) => sum + counts[kind], 0)
  return total > 0
    ? { path: timeline.path, kinds: choice.kinds, teams: choice.teams }
    : null
}
