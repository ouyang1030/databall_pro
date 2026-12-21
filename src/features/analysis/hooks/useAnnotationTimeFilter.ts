import { useMemo, useState } from 'react'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'
import { useProjectStore } from '@/shared/stores/projectStore'
import type { TeamSide } from '@/lib/bindings'
import { isTagButton } from '@/features/annotation/utils/annotationTag'
import {
  FIFA_IN_POSSESSION,
  FIFA_OUT_OF_POSSESSION,
  FIFA_PHASES_IN_POSSESSION,
  FIFA_PHASES_OUT_OF_POSSESSION,
} from '@/features/annotation/utils/fifaRows'
import {
  importedPhases,
  analysisRanges,
  teamRanges,
  type TimeRange,
} from '../utils/analysisRanges'

export interface AnnotationTimeFilter {
  /** The ranges come from imported FIFA phases. */
  fifa: boolean
  /** Some of the annotations the ranges come from have a team: each team's
   *  ranges differ. */
  teamed: boolean
  categoryFilter: string
  subcategoryFilter: string
  labelFilter: string
  setCategoryFilter: (v: string) => void
  setSubcategoryFilter: (v: string) => void
  setLabelFilter: (v: string) => void
  /** Imported FIFA possessions or the current code window's categories */
  categories: string[]
  /** Subcategories for the selected category */
  subcategories: string[]
  /** Labels for the selected subcategory */
  labels: string[]
  /**
   * Compute time ranges (in seconds, data time) for matching annotations:
   * a side's own and those without a team. Returns null if no annotation
   * filter is active (all = "all").
   */
  computeTimeRanges: (side?: TeamSide | null) => TimeRange[] | null
  /** Reset all filters to 'all' */
  resetFilters: () => void
}

// Radix reserves the empty value for clearing a selection. Keep the original
// spelling of nonblank values for exact matches against stored annotations.
function filterOptions(values: (string | null)[]): string[] {
  return [...new Set(values.filter((v): v is string => !!v?.trim()))]
}

export function useAnnotationTimeFilter(): AnnotationTimeFilter {
  const annotations = useAnnotationStore(state => state.annotations)
  const projectId = useProjectStore(state => state.currentProject?.id)
  // The metrics fetch effect depends on stable ranges across loading updates.
  const imported = useMemo(
    () => importedPhases(annotations, projectId),
    [annotations, projectId]
  )
  const fifa = imported !== null
  const teamed = (imported ?? annotations).some(a => a.team !== null)
  const buttons = useCodeWindowStore(state =>
    fifa ? undefined : state.layout?.buttons
  )
  const frameIndex = usePlaybackStore(state => state.frameIndex)
  const fps = usePlaybackStore(state => state.fps)
  const syncOffset = useTrackingStore(state => state.syncOffset)
  const driftRate = useTrackingStore(state => state.driftRate)

  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [subcategoryFilter, setSubcategoryFilter] = useState<string>('all')
  const [labelFilter, setLabelFilter] = useState<string>('all')

  // Only tags create annotations. Legacy tags have no buttonType.
  const tags = buttons?.filter(isTagButton) ?? []
  const categories = fifa
    ? [FIFA_IN_POSSESSION, FIFA_OUT_OF_POSSESSION]
    : filterOptions(tags.map(b => b.category))

  const subcategories = (() => {
    if (categoryFilter === 'all') return []
    if (fifa)
      return categoryFilter === FIFA_IN_POSSESSION
        ? FIFA_PHASES_IN_POSSESSION
        : FIFA_PHASES_OUT_OF_POSSESSION
    const filtered = tags.filter(b => b.category === categoryFilter)
    return filterOptions(filtered.map(b => b.subcategory))
  })()

  const labels = (() => {
    if (subcategoryFilter === 'all') return []
    const filtered = tags.filter(
      b => b.category === categoryFilter && b.subcategory === subcategoryFilter
    )
    return filterOptions(filtered.map(b => b.label))
  })()

  // Annotations with a team mark their team's time only. All keeps the full
  // match.
  const ranges = useMemo(() => {
    const index = frameIndex ?? { fps, count: 0, ptsMs: [] }
    return analysisRanges(
      annotations,
      imported,
      categoryFilter,
      subcategoryFilter,
      labelFilter,
      frame => presentationTimeOfFrame(index, frame) * driftRate + syncOffset
    )
  }, [
    annotations,
    imported,
    categoryFilter,
    subcategoryFilter,
    labelFilter,
    frameIndex,
    fps,
    driftRate,
    syncOffset,
  ])

  const computeTimeRanges = (side: TeamSide | null = null) =>
    teamRanges(ranges, side)

  const resetFilters = () => {
    setCategoryFilter('all')
    setSubcategoryFilter('all')
    setLabelFilter('all')
  }

  return {
    fifa,
    teamed,
    categoryFilter,
    subcategoryFilter,
    labelFilter,
    setCategoryFilter,
    setSubcategoryFilter,
    setLabelFilter,
    categories,
    subcategories,
    labels,
    computeTimeRanges,
    resetFilters,
  }
}
