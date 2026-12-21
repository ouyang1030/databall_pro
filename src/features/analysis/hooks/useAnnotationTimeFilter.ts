import { useMemo, useState } from 'react'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'
import { useProjectStore } from '@/shared/stores/projectStore'
import type { TeamSide } from '@/lib/bindings'
import {
  FIFA_IN_POSSESSION,
  FIFA_OUT_OF_POSSESSION,
  FIFA_PHASES_IN_POSSESSION,
  FIFA_PHASES_OUT_OF_POSSESSION,
} from '@/features/annotation/utils/fifaRows'
import {
  importedPhases,
  analysisRanges,
  type TimeRange,
} from '../utils/analysisRanges'

export interface AnnotationTimeFilter {
  fifa: boolean
  unresolvedCodes: string[]
  assignments: Map<string, TeamSide>
  sideInUse: (code: string, side: TeamSide) => boolean
  assignSide: (code: string, side: TeamSide | null) => void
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
   * Compute time ranges (in seconds, data time) for matching annotations.
   * Returns null if no annotation filter is active (all = "all").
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
  const analysis = useTrackingStore(state => state.providerAnalysis)
  // The metrics fetch effect depends on stable ranges across loading updates.
  const imported = useMemo(
    () => importedPhases(annotations, projectId, analysis),
    [annotations, projectId, analysis]
  )
  const fifa = imported !== null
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

  const [assignments, setAssignments] = useState(new Map<string, TeamSide>())
  const sideInUse = (code: string, side: TeamSide) =>
    [...(imported?.sides ?? []), ...assignments].some(
      ([other, chosen]) => other !== code && chosen === side
    )
  const assignSide = (code: string, side: TeamSide | null) => {
    const next = new Map(assignments)
    if (side) next.set(code, side)
    else next.delete(code)
    setAssignments(next)
  }

  // Only tags create annotations. Legacy tags have no buttonType.
  const tags =
    buttons?.filter(
      b => b.buttonType !== 'text' && b.buttonType !== 'qualifier'
    ) ?? []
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

  // Only imported phase clips are team-specific. All keeps the full match,
  // including events and players without a resolved side.
  const ranges = useMemo(() => {
    const index = frameIndex ?? { fps, count: 0, ptsMs: [] }
    return analysisRanges(
      annotations,
      imported,
      assignments,
      categoryFilter,
      subcategoryFilter,
      labelFilter,
      frame => presentationTimeOfFrame(index, frame) * driftRate + syncOffset
    )
  }, [
    annotations,
    imported,
    assignments,
    categoryFilter,
    subcategoryFilter,
    labelFilter,
    frameIndex,
    fps,
    driftRate,
    syncOffset,
  ])

  const computeTimeRanges = (side: TeamSide | null = null) => {
    if (!ranges) return null
    return fifa && side ? ranges[side] : ranges.shared
  }

  const resetFilters = () => {
    setAssignments(current => (current.size ? new Map() : current))
    setCategoryFilter('all')
    setSubcategoryFilter('all')
    setLabelFilter('all')
  }

  return {
    fifa,
    unresolvedCodes: imported?.unresolved ?? [],
    assignments,
    sideInUse,
    assignSide,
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
