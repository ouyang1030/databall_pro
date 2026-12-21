import type { FifaRowFilterView } from './fifaRowFilter'
import type { TimelineGroupingMode } from './groupAnnotations'

/**
 * What the Timeline's row control shows: FIFA's row filter, or the grouping
 * and whether it can switch to the other one.
 */
export type TimelineRows =
  | { kind: 'fifa'; view: FifaRowFilterView }
  | { kind: 'grouping'; mode: TimelineGroupingMode; canSwitch: boolean }

export function timelineRowsOf(
  fifaView: FifaRowFilterView | null,
  mode: TimelineGroupingMode,
  canSwitch: boolean
): TimelineRows {
  return fifaView
    ? { kind: 'fifa', view: fifaView }
    : { kind: 'grouping', mode, canSwitch }
}
