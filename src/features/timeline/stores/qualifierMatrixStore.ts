import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import type { TrackGroup } from '../utils/groupAnnotations'
import type { TimelineFilter } from '../utils/timelineFilter'
import type { FilterOptions } from '../hooks/useTimelineFilter'
import type { TimelineRows } from '../utils/timelineRows'

/** What the main window's Timeline hands to the matrix. */
export interface QualifierMatrixSource {
  projectId: string
  projectName: string
  /** The Timeline's rows, holding only the annotations the filter passes. */
  groups: TrackGroup[]
  rows: TimelineRows
  filter: TimelineFilter
  /** What the filter panel offers. */
  options: FilterOptions
}

interface QualifierMatrixState {
  /** Null while no Timeline shows a project. */
  source: QualifierMatrixSource | null
  /** Whether the Matrix window is open, as far as the main window knows. */
  windowOpen: boolean
  setSource: (source: QualifierMatrixSource | null) => void
  setWindowOpen: (open: boolean) => void
}

export const useQualifierMatrixStore = create<QualifierMatrixState>()(
  devtools(
    set => ({
      source: null,
      windowOpen: false,
      setSource: source => set({ source }, undefined, 'setSource'),
      setWindowOpen: open =>
        set({ windowOpen: open }, undefined, 'setWindowOpen'),
    }),
    { name: 'qualifier-matrix-store' }
  )
)
