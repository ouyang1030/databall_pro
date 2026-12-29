import type { ZonePart, ZoneStretch } from '@/lib/bindings'
import {
  hasHalves,
  type PeriodStarts,
} from '@/features/timeline/utils/matchTime'
import { matchClock, PERIODS } from './eventScope'

/** The five speed zones, slowest first: the columns, bars and areas. */
export const ZONES = [
  { key: 'walk', field: 'walkDistanceKm', color: '#71717A' },
  { key: 'jog', field: 'jogDistanceKm', color: '#22C55E' },
  { key: 'run', field: 'runDistanceKm', color: '#EAB308' },
  { key: 'hsr', field: 'hsrDistanceKm', color: '#F97316' },
  { key: 'sprint', field: 'sprintDistanceKm', color: '#EF4444' },
] as const

/** The minutes that a point stands for, and the parts of 10 s in them. */
export const WINDOW = 5
const PARTS = WINDOW * 6
/** The share of the window in which the player has to be tracked. */
const TRACKED = 0.95

export interface ZonePoint {
  /** The middle of the window: minutes shown before it, without the breaks. */
  x: number
  /** The window in match time, as `41:20 – 45+1:20`. */
  label: string
  total: number
  /** Metres in each zone. */
  metres: number[]
  /** Per cent of the total; none without any. */
  shares: number[] | null
}

/** The areas end here. */
interface Break {
  x: number
  metres?: undefined
  shares?: undefined
}

const sum = (parts: ZonePart[], of: (part: ZonePart) => number) =>
  parts.reduce((total, part) => total + of(part), 0)

/**
 * A player's distance by zone in every window of five minutes, one every ten
 * seconds. Windows lie between the first and the last movement of a period, and
 * lost time is not made up for.
 */
export function zoneTimeline(stretches: ZoneStretch[], starts: PeriodStarts) {
  const known = hasHalves(starts)
  const points: (ZonePoint | Break)[] = []
  const ticks: { x: number; label: string }[] = []
  const breaks: number[] = []
  const minutes = stretches.reduce((n, of) => n + of.lengthMs / 60_000, 0)
  const step = minutes > 30 ? 15 : 5
  let end = 0
  for (const [i, { period, startMs, lengthMs, parts }] of stretches.entries()) {
    const origin = end
    const from = startMs / 60_000
    const to = from + lengthMs / 60_000
    end += to - from
    if (i) {
      breaks.push(origin)
      points.push({ x: origin })
    }

    const [base, length] = (known && PERIODS[period - 1]) || [0, Infinity]
    const isLast = i === stretches.length - 1
    for (let m = Math.ceil(from / step) * step; m <= to; m += step)
      // The next period begins with the minute that this one should end with.
      if (m < length || (isLast && m === length))
        ticks.push({ x: origin + m - from, label: `${base + m}′` })

    const kickOff = known ? (starts.find(([id]) => id === period)?.[1] ?? 0) : 0
    const clock = (minute: number) =>
      matchClock(kickOff + Math.round((from + minute) * 60), period, starts)
    const tracked = parts.flatMap((of, at) => (of.trackedMs > 0 ? [at] : []))
    const last = tracked.at(-1) ?? -1
    for (let at = tracked[0] ?? 0; at + PARTS <= last + 1; at++) {
      const minute = at / 6
      // The last part may be shorter than the others.
      if (minute + WINDOW > to - from + 1e-9) break
      const x = origin + minute + WINDOW / 2
      const inside = parts.slice(at, at + PARTS)
      if (sum(inside, of => of.trackedMs) < TRACKED * WINDOW * 60_000) {
        points.push({ x })
        continue
      }
      const metres = ZONES.map((_, zone) =>
        sum(inside, of => of.metres[zone] ?? 0)
      )
      const total = metres.reduce((a, b) => a + b, 0)
      points.push({
        x,
        label: `${clock(minute)} – ${clock(minute + WINDOW)}`,
        total,
        metres,
        shares: total > 0 ? metres.map(of => (100 * of) / total) : null,
      })
    }
  }
  return { points, ticks, breaks, end, isEmpty: !points.some(of => of.metres) }
}
