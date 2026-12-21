import type { FifaRowKind, FifaTimelineSummary } from '@/lib/bindings'

/** The import dialog's choice of FIFA timeline rows. */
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

// In the Timeline filter's order.
export const FIFA_ROW_KINDS: FifaRowKind[] = ['phase', 'event', 'player']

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
    teams: [...fullest.teams],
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
