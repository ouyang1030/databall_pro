import type { FifaRowKind } from '@/lib/bindings'
import { useUIStore } from '@/shared/stores/uiStore'
import {
  filterForKind,
  NO_FILTER,
  type TimelineFilter,
} from '../utils/timelineFilter'

/**
 * What narrows the Timeline's annotations, remembered per project, as it
 * applies to the FIFA kind shown.
 */
export function useTimelineFilter(
  projectId: string | null,
  kind: FifaRowKind | null
): {
  filter: TimelineFilter
  change: (filter: TimelineFilter) => void
} {
  const stored = useUIStore(state =>
    projectId ? state.timelineFilters[projectId] : undefined
  )
  const filter = filterForKind(stored ?? NO_FILTER, kind)
  const change = (next: TimelineFilter) => {
    if (projectId) useUIStore.getState().setTimelineFilter(projectId, next)
  }
  return { filter, change }
}
