import type { TimelineGroupingMode } from './groupAnnotations'

/** What the Timeline's row control shows. */
export interface TimelineRows {
  /** How the rows group; beside FIFA's rows, the other annotations'. */
  mode: TimelineGroupingMode
  /** Whether it can switch to the other grouping. */
  canSwitch: boolean
  /** FIFA annotations of the first import format, shown as plain rows. */
  legacyFifa: boolean
}
