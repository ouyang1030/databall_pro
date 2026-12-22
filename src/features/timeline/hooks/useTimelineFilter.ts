import type { Annotation, FifaRowKind } from '@/lib/bindings'
import {
  teamNamesOf,
  type TeamNames,
} from '@/features/annotation/utils/annotationTeam'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { hasHalves, timeWindow } from '../utils/matchTime'
import {
  qualifierOptions,
  type QualifierOptionGroup,
} from '../utils/qualifierFilter'
import { qualifierOrder } from '../utils/qualifierOrder'
import {
  codeOptions,
  fifaKindsOf,
  isOffered,
  matchesTimelineFilter,
  NO_FILTER,
  resolveFilter,
  type CodeNode,
  type TimelineFilter,
  type TimelineSource,
} from '../utils/timelineFilter'

/** What the filter panel offers for a project, and how much passes. */
export interface FilterOptions {
  /** The FIFA kinds the project holds; without any there is one source. */
  kinds: FifaRowKind[]
  /** The sources shown. */
  sources: TimelineSource[]
  /** The teams' names; null while there is no team to choose. */
  teams: TeamNames | null
  /** Whether the halves are known. */
  times: boolean
  codes: CodeNode[]
  qualifiers: QualifierOptionGroup[]
  /** How many annotations pass the filter, and how many the sources hold. */
  shown: number
  total: number
}

/**
 * The project's one filter, as it applies now, with what its panel offers and
 * the annotations that pass. `dataTeams` offers the teams of the tracking data
 * too, for a view of that data. `anyTeam` offers and passes the annotations of
 * both teams whatever team is chosen, for a view that pairs a team's data with
 * its opponent's annotations.
 */
export function useTimelineFilter(
  projectId: string | null,
  dataTeams = false,
  anyTeam = false
): {
  filter: TimelineFilter
  options: FilterOptions
  passing: Annotation[]
  change: (filter: TimelineFilter) => void
} {
  const stored = useUIStore(state =>
    projectId ? state.timelineFilters[projectId] : undefined
  )
  const all = useAnnotationStore(state => state.annotations)
  const layout = useCodeWindowStore(state => state.layout)
  const analysis = useTrackingStore(state => state.providerAnalysis)
  const syncOffset = useTrackingStore(state => state.syncOffset)
  const driftRate = useTrackingStore(state => state.driftRate)
  const frameIndex = usePlaybackStore(state => state.frameIndex)
  const fps = usePlaybackStore(state => state.fps)

  const annotations = all.filter(a => a.projectId === projectId)
  const kinds = fifaKindsOf(annotations)
  const starts = analysis?.periodStarts ?? []
  const times = hasHalves(starts)
  const teams =
    annotations.some(a => a.team !== null) ||
    (dataTeams && (analysis?.teams.length ?? 0) > 0)
  const { filter, sources } = resolveFilter(stored ?? NO_FILTER, {
    kinds,
    teams,
    times,
  })

  const window = timeWindow(starts, filter.time)
  // An annotation belongs where it starts.
  const isInTime = (annotation: Annotation) => {
    if (!window) return true
    const index = frameIndex ?? { fps, count: 0, ptsMs: [] }
    const time =
      presentationTimeOfFrame(index, annotation.startFrame) * driftRate +
      syncOffset
    return time >= window[0] && time < window[1]
  }
  const offered = annotations.filter(a =>
    isOffered(a, sources, anyTeam ? undefined : filter.team)
  )
  const inTime = offered.filter(isInTime)
  const passing = inTime.filter(a => matchesTimelineFilter(a, filter))
  const options: FilterOptions = {
    kinds,
    sources,
    teams: teams ? teamNamesOf(analysis) : null,
    times,
    codes: codeOptions(offered, filter.codes),
    qualifiers: qualifierOptions(
      inTime.filter(a =>
        matchesTimelineFilter(a, { ...filter, qualifiers: [] })
      ),
      filter.qualifiers,
      qualifierOrder(layout)
    ),
    shown: passing.length,
    total: annotations.filter(a => isOffered(a, sources, undefined)).length,
  }
  const change = (next: TimelineFilter) => {
    if (projectId) useUIStore.getState().setTimelineFilter(projectId, next)
  }
  return { filter, options, passing, change }
}
