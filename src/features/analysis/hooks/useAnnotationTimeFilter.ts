/**
 * Shared hook for annotation-based time range filtering.
 *
 * Used by PhysicalMetricsDialog and PlayerHeatmapDialog to filter analysis
 * by code window button annotations (Category → Subcategory → Label).
 *
 * Returns time ranges in **seconds** (data time, after sync transform).
 */
import { useState, useCallback, useMemo } from 'react'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'

export interface AnnotationTimeFilter {
  categoryFilter: string
  subcategoryFilter: string
  labelFilter: string
  setCategoryFilter: (v: string) => void
  setSubcategoryFilter: (v: string) => void
  setLabelFilter: (v: string) => void
  /** Available category names from the code window buttons */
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
  const buttons = useCodeWindowStore(state => state.layout?.buttons)
  const fps = usePlaybackStore(state => state.fps)
  const syncOffset = useTrackingStore(state => state.syncOffset)
  const driftRate = useTrackingStore(state => state.driftRate)

  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [subcategoryFilter, setSubcategoryFilter] = useState<string>('all')
  const [labelFilter, setLabelFilter] = useState<string>('all')

  // Derive filter options from code window buttons
  const categories = useMemo(() => {
    if (!buttons) return []
    const unique = new Set(buttons.map(b => b.category))
    return [...unique]
  }, [buttons])

  const subcategories = useMemo(() => {
    if (!buttons || categoryFilter === 'all') return []
    const filtered = buttons.filter(b => b.category === categoryFilter)
    const unique = new Set(
      filtered.map(b => b.subcategory).filter((s): s is string => s !== null)
    )
    return [...unique]
  }, [buttons, categoryFilter])

  const labels = useMemo(() => {
    if (!buttons || subcategoryFilter === 'all') return []
    const filtered = buttons.filter(
      b => b.category === categoryFilter && b.subcategory === subcategoryFilter
    )
    return filtered.map(b => b.label)
  }, [buttons, categoryFilter, subcategoryFilter])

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
