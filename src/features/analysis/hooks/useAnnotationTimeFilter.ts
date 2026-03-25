/**
 * Shared hook for annotation-based time range filtering.
 *
 * Used by PhysicalMetricsDialog and PlayerHeatmapDialog to filter analysis
 * by coding scheme annotations (Category → Subcategory → Label).
 *
 * Returns time ranges in **seconds** (data time, after sync transform).
 */
import { useState, useCallback } from 'react'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeStore } from '@/shared/stores/codeStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'

export interface AnnotationTimeFilter {
  categoryFilter: string
  subcategoryFilter: string
  labelFilter: string
  setCategoryFilter: (v: string) => void
  setSubcategoryFilter: (v: string) => void
  setLabelFilter: (v: string) => void
  /** Available category names from the active coding scheme */
  categories: string[]
  /** Subcategories for the selected category */
  subcategories: string[]
  /** Labels for the selected subcategory */
  labels: string[]
  /**
   * Compute time ranges (in seconds, data time) for matching annotations.
   * Returns null if no annotation filter is active (all = "all").
   */
  computeTimeRanges: () => [number, number][] | null
  /** Reset all filters to 'all' */
  resetFilters: () => void
}

export function useAnnotationTimeFilter(): AnnotationTimeFilter {
  const annotations = useAnnotationStore(state => state.annotations)
  const activeScheme = useCodeStore(state => state.activeScheme)
  const fps = usePlaybackStore(state => state.fps)
  const syncOffset = useTrackingStore(state => state.syncOffset)
  const driftRate = useTrackingStore(state => state.driftRate)

  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [subcategoryFilter, setSubcategoryFilter] = useState<string>('all')
  const [labelFilter, setLabelFilter] = useState<string>('all')

  // Derive filter options from coding scheme
  const categories = activeScheme?.phases.map(p => p.name) ?? []

  const subcategories =
    categoryFilter !== 'all'
      ? (activeScheme?.phases
          .find(p => p.name === categoryFilter)
          ?.subphases.map(s => s.name) ?? [])
      : []

  const labels =
    subcategoryFilter !== 'all'
      ? (activeScheme?.phases
          .find(p => p.name === categoryFilter)
          ?.subphases.find(s => s.name === subcategoryFilter)
          ?.formations.map(f => f.name) ?? [])
      : []

  const computeTimeRanges = useCallback((): [number, number][] | null => {
    if (
      categoryFilter === 'all' &&
      subcategoryFilter === 'all' &&
      labelFilter === 'all'
    ) {
      return null
    }

    const filtered = annotations.filter(a => {
      if (categoryFilter !== 'all' && a.category !== categoryFilter)
        return false
      if (subcategoryFilter !== 'all' && a.subcategory !== subcategoryFilter)
        return false
      if (labelFilter !== 'all' && a.label !== labelFilter) return false
      return true
    })

    return filtered
      .filter(a => a.endFrame !== null)
      .map(a => {
        const startSec = a.startFrame / fps
        const endSec = (a.endFrame ?? a.startFrame) / fps
        const startData = startSec * driftRate + syncOffset
        const endData = endSec * driftRate + syncOffset
        return [startData, endData] as [number, number]
      })
  }, [
    annotations,
    categoryFilter,
    subcategoryFilter,
    labelFilter,
    fps,
    driftRate,
    syncOffset,
  ])

  const resetFilters = useCallback(() => {
    setCategoryFilter('all')
    setSubcategoryFilter('all')
    setLabelFilter('all')
  }, [])

  return {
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
