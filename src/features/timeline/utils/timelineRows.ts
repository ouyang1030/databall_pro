import type { TimelineFilterView } from './fifaRowFilter'
import type { TimelineGroupingMode } from './groupAnnotations'

/**
 * What the Timeline's row control shows: FIFA's row filter, the team choice,
 * and the grouping and whether it can switch to the other one. Beside FIFA's
 * rows, the grouping is the other annotations'.
 */
export interface TimelineRows extends TimelineFilterView {
  mode: TimelineGroupingMode
  canSwitch: boolean
}

export function timelineRowsOf(
  view: TimelineFilterView,
  mode: TimelineGroupingMode,
  canSwitch: boolean
): TimelineRows {
  return { ...view, mode, canSwitch }
}
