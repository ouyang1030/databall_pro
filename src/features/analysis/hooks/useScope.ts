import { useState } from 'react'
import { useTimelineFilter } from '@/features/timeline/hooks/useTimelineFilter'
import type { TimelineFilter } from '@/features/timeline/utils/timelineFilter'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import type { TimeRange } from '../utils/analysisRanges'
import { choosesAnnotations } from '../utils/eventScope'
import type { PlayerConditions } from '../utils/playerScopes'

/** Counts the projects and datasets shown, so that each starts a view anew. */
export function useDatasetVersion(): number {
  const project = useProjectStore(s => s.currentProject?.id)
  const data = useTrackingStore(s => s.providerAnalysis)
  const [shown, setShown] = useState({ project, data, version: 0 })
  if (shown.project !== project || shown.data !== data)
    setShown({ project, data, version: shown.version + 1 })
  return shown.version
}

/**
 * Whether only the time of the filter's annotations counts. That ends, with
 * `restored` to say so, once the filter names none, and choosing others does
 * not bring it back.
 */
export function useAnnotated(filter: TimelineFilter) {
  const [range, setRange] = useState<'whole' | 'annotated' | 'restored'>(
    'whole'
  )
  const narrowed = choosesAnnotations(filter)
  if (range === 'annotated' && !narrowed) setRange('restored')
  else if (range === 'restored' && narrowed) setRange('whole')
  return {
    annotated: range === 'annotated',
    restored: range === 'restored',
    setAnnotated: (on: boolean) => setRange(on ? 'annotated' : 'whole'),
  }
}

/** Side A of a comparison: conditions as they were, never their results. */
export function useComparison<T>() {
  const [pin, setPin] = useState<T | null>(null)
  const [started, setStarted] = useState(0)
  return {
    pin,
    /** How many comparisons began: each opens the filter for side B. */
    started,
    compare: (live: T) => {
      setPin(structuredClone(live))
      if (!pin) setStarted(started + 1)
    },
    end: () => setPin(null),
  }
}

/** What the views of one player and the table of all players share. */
export function usePlayerScope() {
  const project = useProjectStore(s => s.currentProject?.id ?? null)
  const shared = useTimelineFilter(project, true)
  const range = useAnnotated(shared.filter)
  const comparison = useComparison<PlayerConditions>()
  const [crop, setCrop] = useState<TimeRange | null>(null)
  // CSV files carry no unit; the answer holds for the next player too.
  const [confirmCsv, setConfirmCsv] = useState(false)
  const live: PlayerConditions = {
    filter: shared.filter,
    sources: shared.options.sources,
    annotated: range.annotated,
    crop,
  }
  return {
    project,
    shared,
    range,
    comparison,
    live,
    setCrop,
    confirmCsv,
    setConfirmCsv,
  }
}
export type PlayerScopeState = ReturnType<typeof usePlayerScope>
