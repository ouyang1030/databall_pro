import type { FifaRowFilterView } from './fifaRowFilter'
import type { TimelineGroupingMode } from './groupAnnotations'

/**
 * What the Timeline's row control shows: FIFA's row filter, or the grouping
 * and whether it can switch to the other one. Beside FIFA's rows, the
 * grouping is the other coders'.
 */
export type TimelineRows =
  | {
      kind: 'fifa'
      view: FifaRowFilterView
      mode: TimelineGroupingMode
      canSwitch: boolean
    }
  | { kind: 'grouping'; mode: TimelineGroupingMode; canSwitch: boolean }

export function timelineRowsOf(
  fifaView: FifaRowFilterView | null,
  mode: TimelineGroupingMode,
  canSwitch: boolean
): TimelineRows {
  return fifaView
    ? { kind: 'fifa', view: fifaView, mode, canSwitch }
    : { kind: 'grouping', mode, canSwitch }
}
