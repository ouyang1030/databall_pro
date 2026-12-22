import type { Annotation, TeamSide } from '@/lib/bindings'
import { fifaKindOf } from '@/features/annotation/utils/fifaRows'
import {
  matchesTimelineFilter,
  type TimelineFilter,
  type TimelineSource,
} from '@/features/timeline/utils/timelineFilter'
import {
  timeWindow,
  type PeriodStarts,
} from '@/features/timeline/utils/matchTime'
import { mergedRanges, type TimeRange } from './analysisRanges'
import type { DataClock } from './eventScope'

export interface PlayerConditions {
  filter: TimelineFilter
  /** The sources the filter shows. */
  sources: TimelineSource[]
  annotated: boolean
  crop: TimeRange | null
}

export function playerScopes(
  conditions: PlayerConditions,
  side: TeamSide | null,
  annotations: Annotation[],
  at: (frame: number) => number,
  starts: PeriodStarts,
  extent: TimeRange
) {
  const { filter, sources, annotated, crop } = conditions
  const [from, to] = timeWindow(starts, filter.time) ?? extent
  const lo = Math.max(from, extent[0], crop ? at(crop[0]) : -Infinity)
  const hi = Math.min(to, extent[1], crop ? at(crop[1]) : Infinity)
  const groups = new Map<
    string,
    { source: TimelineSource; name: string; ranges: TimeRange[] }
  >()
  let skipped = 0
  const total: TimeRange[] = []
  if ((!filter.team || filter.team === side) && lo < hi) {
    if (!annotated) total.push([lo, hi])
    else
      for (const a of annotations) {
        const source = fifaKindOf(a)
        if (
          !sources.includes(source) ||
          (a.team && a.team !== side) ||
          !matchesTimelineFilter(a, filter)
        )
          continue
        if (a.endFrame === null || a.endFrame <= a.startFrame) {
          skipped++
          continue
        }
        const range: TimeRange = [
          Math.max(lo, at(a.startFrame)),
          Math.min(hi, at(a.endFrame)),
        ]
        if (!(range[0] < range[1])) continue
        const key = JSON.stringify([source, a.category, a.subcategory || null])
        const group = groups.get(key) ?? {
          source,
          name: [a.category, a.subcategory].filter(Boolean).join(' › '),
          ranges: [] as TimeRange[],
        }
        group.ranges.push(range)
        groups.set(key, group)
        total.push(range)
      }
  }
  const rows = [...groups.values()].map(g => ({
    ...g,
    ranges: mergedRanges(g.ranges),
  }))
  const union = mergedRanges(total)
  const duration = (ranges: TimeRange[]) =>
    ranges.reduce((n, [a, b]) => n + b - a, 0)
  const overlap =
    rows.reduce((n, g) => n + duration(g.ranges), 0) > duration(union) + 1e-8
  return { union, rows, skipped, overlap }
}

/** The data time the conditions give a side's players; null for all of it. */
export function playerRanges(
  conditions: PlayerConditions,
  side: TeamSide | null,
  annotations: Annotation[],
  { at, starts }: Pick<DataClock, 'at' | 'starts'>
): TimeRange[] | null {
  const { filter, annotated } = conditions
  if (filter.team && filter.team !== side) return []
  if (annotated)
    return playerScopes(conditions, side, annotations, at, starts, [
      -Infinity,
      Infinity,
    ]).union
  const window = timeWindow(starts, filter.time)
  if (!window) return null
  const [from, to] = window
  return from < to ? [[from, Math.min(to, Number.MAX_SAFE_INTEGER / 1000)]] : []
}
