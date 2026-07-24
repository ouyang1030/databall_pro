import type { HoldSegment, VfxEffect } from '../types'
import { isDynamicEffect } from './effectClassify'
import { isEffectVisibleInPresentation } from './presentationTime'

export interface DrawingDot {
  ms: number
  /** Static + dynamic, counting upstream drawings still visible at this frame. */
  total: number
  static: number
  dynamic: number
}

/** One sorted marker per distinct source frame carrying drawings. */
export function buildDrawingDotGroups(
  effects: readonly VfxEffect[],
  holds: readonly HoldSegment[]
): DrawingDot[] {
  const holdSourceById = new Map(holds.map(hold => [hold.id, hold.sourceMs]))
  const dotMsOf = (effect: VfxEffect) =>
    effect.holdId != null
      ? (holdSourceById.get(effect.holdId) ?? effect.startMs ?? 0)
      : (effect.startMs ?? 0)
  const byMs = new Map<
    number,
    { ms: number; static: number; dynamic: number }
  >()
  const carriers: { ms: number; effect: VfxEffect }[] = []

  for (const effect of effects) {
    const ms = dotMsOf(effect)
    const group = byMs.get(ms) ?? { ms, static: 0, dynamic: 0 }
    if (isDynamicEffect(effect)) {
      group.dynamic += 1
      carriers.push({ ms, effect })
    } else {
      group.static += 1
    }
    byMs.set(ms, group)
  }

  return [...byMs.values()]
    .map(group => {
      const carried = carriers.filter(
        carrier =>
          carrier.ms < group.ms &&
          isEffectVisibleInPresentation(carrier.effect, group.ms, null)
      ).length
      return {
        ms: group.ms,
        static: group.static,
        dynamic: group.dynamic + carried,
        total: group.static + group.dynamic + carried,
      }
    })
    .sort((a, b) => a.ms - b.ms)
}

export function scrollDrawingDotIntoView(
  scroller: Pick<HTMLDivElement, 'clientWidth' | 'scrollLeft' | 'scrollWidth'>,
  markerX: number
): void {
  const margin = 8
  const left = scroller.scrollLeft
  const right = left + scroller.clientWidth
  if (markerX >= left + margin && markerX <= right - margin) return
  const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth)
  scroller.scrollLeft = Math.min(
    maxScroll,
    Math.max(0, markerX - scroller.clientWidth / 2)
  )
}
