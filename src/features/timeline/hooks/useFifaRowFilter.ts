import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore, type TimelineFifaFilter } from '@/shared/stores/uiStore'
import { teamNamesOf } from '@/features/annotation/utils/annotationTeam'
import {
  changedFilter,
  resolveTimelineFilter,
  type TimelineFilterView,
} from '../utils/fifaRowFilter'

/**
 * The Timeline's row filter, remembered per project: FIFA's kind, and the
 * team of every annotation with one. Team names come from the active dataset.
 */
export function useFifaRowFilter(projectId: string | null): {
  view: TimelineFilterView
  change: (change: Partial<TimelineFifaFilter>) => void
} {
  const annotations = useAnnotationStore(state => state.annotations)
  const stored = useUIStore(state =>
    projectId ? state.timelineFifaFilters[projectId] : undefined
  )
  const analysis = useTrackingStore(state => state.providerAnalysis)
  const view = resolveTimelineFilter(
    annotations.filter(a => a.projectId === projectId),
    teamNamesOf(analysis),
    stored
  )
  const change = (next: Partial<TimelineFifaFilter>) => {
    if (!projectId) return
    useUIStore
      .getState()
      .setTimelineFifaFilter(projectId, changedFilter(view, next))
  }
  return { view, change }
}
