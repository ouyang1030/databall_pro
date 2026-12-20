import type { TeamSide } from '@/lib/bindings'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore, type TimelineFifaFilter } from '@/shared/stores/uiStore'
import {
  FIFA_CODER_ID,
  fifaTeamSides,
} from '@/features/annotation/utils/fifaRows'
import {
  resolveFifaRowFilter,
  type FifaRowFilterView,
} from '../utils/fifaRowFilter'

/**
 * The Timeline's FIFA row filter, remembered per project; `view` is null
 * without FIFA annotations. Rows are read from labels (a phase's category is
 * its possession); sides and team names come from the active dataset.
 */
export function useFifaRowFilter(projectId: string | null): {
  view: FifaRowFilterView | null
  change: (change: Partial<TimelineFifaFilter>) => void
} {
  const annotations = useAnnotationStore(state => state.annotations)
  const stored = useUIStore(state =>
    projectId ? state.timelineFifaFilters[projectId] : undefined
  )
  const analysis = useTrackingStore(state => state.providerAnalysis)
  const rowNames = [
    ...new Set(
      annotations
        .filter(a => a.projectId === projectId && a.coderId === FIFA_CODER_ID)
        .map(a => a.label.trim())
    ),
  ]
  const teamNames: Partial<Record<TeamSide, string>> = {}
  for (const team of analysis?.teams ?? []) {
    const side = team.side.toLowerCase()
    if ((side === 'home' || side === 'away') && team.name)
      teamNames[side] = team.name
  }
  const view =
    rowNames.length > 0
      ? resolveFifaRowFilter(
          rowNames,
          fifaTeamSides(rowNames, analysis?.players ?? []),
          teamNames,
          stored
        )
      : null
  const change = (next: Partial<TimelineFifaFilter>) => {
    if (!projectId || !view) return
    useUIStore.getState().setTimelineFifaFilter(projectId, {
      kind: view.kind,
      team: view.team,
      ...next,
    })
  }
  return { view, change }
}
