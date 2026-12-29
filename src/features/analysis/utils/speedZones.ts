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

interface Reading {
  /** The window in match time, as `41:20 – 45+1:20`. */
  label: string
  total: number
  /** Metres in each zone. */
  metres: number[]
  /** Per cent of the total; none without any. */
  shares: number[] | null
}

export interface ZonePoint extends Reading {
  /** Minutes shown before it, without the breaks. */
  x: number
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
 * A player's distance by zone in the five minutes around every ten seconds.
 * Those lie between the first and the last movement of a period, and lost time
 * is not made up for. Where they would reach beyond, the nearest five minutes
 * count: a shorter window scaled up would show peaks that never were.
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
    const reading = (at: number): Reading | undefined => {
      const inside = parts.slice(at, at + PARTS)
      if (sum(inside, of => of.trackedMs) < TRACKED * WINDOW * 60_000)
        return undefined
      const metres = ZONES.map((_, zone) =>
        sum(inside, of => of.metres[zone] ?? 0)
      )
      const total = metres.reduce((a, b) => a + b, 0)
      return {
        label: `${clock(at / 6)} – ${clock(at / 6 + WINDOW)}`,
        total,
        metres,
        shares: total > 0 ? metres.map(of => (100 * of) / total) : null,
      }
    }
    // The last part may be shorter than the others.
    const whole = Math.floor(lengthMs / 10_000)
    const tracked = parts.flatMap((of, at) => (of.trackedMs > 0 ? [at] : []))
    const last = Math.min(whole, (tracked.at(-1) ?? -1) + 1) - PARTS
    const first = tracked[0] ?? 0
    const windows = parts.map((_, at) =>
      at >= first && at <= last ? reading(at) : undefined
    )
    let isOpen = false
    for (let at = 0; at <= whole; at++) {
      const middle = at - PARTS / 2
      let found = windows[middle]
      for (let d = 1; !found && d <= PARTS / 2; d++)
        found = windows[middle - d] ?? windows[middle + d]
      if (found) points.push({ x: origin + at / 6, ...found })
      else if (isOpen) points.push({ x: origin + at / 6 })
      isOpen = !!found
      if (found && at === whole) points.push({ x: end, ...found })
    }
  }
  return { points, ticks, breaks, end, isEmpty: !points.some(of => of.metres) }
}
