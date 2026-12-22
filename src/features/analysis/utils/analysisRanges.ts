import type { Annotation, TeamSide } from '@/lib/bindings'
import { fifaKindOf } from '@/features/annotation/utils/fifaRows'

export type TimeRange = [number, number]

/** A project's imported FIFA phases; null without any. */
export function importedPhases(
  annotations: Annotation[],
  projectId: string | undefined
): Annotation[] | null {
  const phases = annotations.filter(
    a => a.projectId === projectId && fifaKindOf(a) === 'phase'
  )
  return phases.length ? phases : null
}

/** FIFA clips overlap, including counter-press and defensive transition. */
export function mergedRanges(ranges: TimeRange[]): TimeRange[] {
  const merged: TimeRange[] = []
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end)
      continue
    const last = merged.at(-1)
    if (last && last[1] >= start) last[1] = Math.max(last[1], end)
    else merged.push([start, end])
  }
  return merged
}

/** Search the disjoint intervals once per event or tracking sample. */
export function inTimeRanges(
  ranges: TimeRange[] | null,
  time: number
): boolean {
  if (!ranges) return true
  let low = 0
  let high = ranges.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    const [start, end] = ranges[mid] as TimeRange
    if (time < start) high = mid - 1
    else if (time >= end) low = mid + 1
    else return true
  }
  return false
}

/** The ranges of each team's annotations, and of those without a team. */
export type AnalysisRanges = Record<TeamSide | 'shared', TimeRange[]>

/**
 * The ranges of the annotations the filters pick: the imported FIFA phases
 * if there are any, else the other annotations. Null while no category is
 * chosen.
 */
export function analysisRanges(
  annotations: Annotation[],
  phases: Annotation[] | null,
  categoryFilter: string,
  subcategoryFilter: string,
  labelFilter: string,
  at: (frame: number) => number
): AnalysisRanges | null {
  if (categoryFilter === 'all') return null
  const ranges: AnalysisRanges = { home: [], away: [], shared: [] }
  for (const a of phases ?? annotations) {
    if (a.endFrame === null || a.category !== categoryFilter) continue
    if (subcategoryFilter !== 'all' && a.subcategory !== subcategoryFilter)
      continue
    if (!phases && labelFilter !== 'all' && a.label !== labelFilter) continue
    ranges[a.team ?? 'shared'].push([at(a.startFrame), at(a.endFrame)])
  }
  return {
    home: mergedRanges(ranges.home),
    away: mergedRanges(ranges.away),
    shared: mergedRanges(ranges.shared),
  }
}

/**
 * A team's time: its own annotations' and those without a team. Without a
 * side (an event of no team), only those without a team.
 */
export function teamRanges(
  ranges: AnalysisRanges | null,
  side: TeamSide | null
): TimeRange[] | null {
  if (!ranges) return null
  return side
    ? mergedRanges([...ranges[side], ...ranges.shared])
    : ranges.shared
}
