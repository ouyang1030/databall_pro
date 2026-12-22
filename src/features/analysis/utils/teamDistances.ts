import type { TeamDistanceTimeSeries } from '@/lib/bindings'
import {
  hasHalves,
  type PeriodStarts,
} from '@/features/timeline/utils/matchTime'
import { PERIODS } from './eventScope'

/** Kilometres of both teams, and by how much the home team ran more. */
export interface Lead {
  /** Minutes of data from kick-off, without the breaks. */
  x: number
  /** The match time, as `45+2′` or `25–30′`. */
  label: string
  home: number
  away: number
  lead: number
}

const SPAN = 5

/**
 * The teams' distances up to every minute and in every five minutes. The time
 * added to a period is one span of its own.
 */
export function teamDistances(
  points: TeamDistanceTimeSeries[],
  starts: PeriodStarts
) {
  const known = hasHalves(starts)
  const periods = new Map<number, { home: number; away: number }[]>()
  for (const { side, period, minute, distanceKm } of points) {
    if (side === null) continue
    const minutes = periods.get(period) ?? []
    while (minutes.length <= minute) minutes.push({ home: 0, away: 0 })
    const own = minutes[minute]
    if (own) own[side] += distanceKm
    periods.set(period, minutes)
  }

  const total: Lead = { x: 0, label: '0′', home: 0, away: 0, lead: 0 }
  const running = [{ ...total }]
  const spans: (Lead & { to: number })[] = []
  const ticks: { x: number; label: string }[] = []
  const breaks: number[] = []
  const all = [...periods].sort(([a], [b]) => a - b)
  for (const [i, [period, minutes]] of all.entries()) {
    const [base, length] = (known && PERIODS[period - 1]) || [0, Infinity]
    const start = total.x
    if (i) breaks.push(start)
    const isLast = i === all.length - 1
    for (let m = 0; m < minutes.length || (isLast && m === length); m += 15)
      if (m < length || isLast)
        ticks.push({ x: start + m, label: `${base + m}′` })
    for (const [minute, { home, away }] of minutes.entries()) {
      const end = minute + 1
      total.x = start + end
      total.home += home
      total.away += away
      running.push({
        ...total,
        lead: total.home - total.away,
        label:
          end > length ? `${base + length}+${end - length}′` : `${base + end}′`,
      })
      const from = Math.min(length, minute - (minute % SPAN))
      if (minute === from)
        spans.push({
          x: start + from,
          to: total.x,
          label:
            from === length
              ? `${base + length}′+`
              : `${base + from}–${base + from + SPAN}′`,
          home: 0,
          away: 0,
          lead: 0,
        })
      const span = spans.at(-1)
      if (!span) continue
      span.to = total.x
      span.home += home
      span.away += away
      span.lead = span.home - span.away
    }
  }
  return { running, spans, ticks, breaks, total: running.at(-1) ?? total }
}

/** Round steps around zero, with room for both teams. */
export function leadAxis(leads: number[]): { step: number; ticks: number[] } {
  const [min, max] = [Math.min(0, ...leads), Math.max(0, ...leads)]
  const step =
    [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10].find(of => (max - min) / of <= 4) ?? 20
  const below = Math.max(1, Math.ceil(-min / step))
  const above = Math.max(1, Math.ceil(max / step))
  return {
    step,
    ticks: Array.from({ length: below + above + 1 }, (_, i) =>
      Number(((i - below) * step).toFixed(2))
    ),
  }
}
