import { describe, expect, it } from 'vitest'
import type { ZonePart, ZoneStretch } from '@/lib/bindings'
import { zoneTimeline, type ZonePoint } from '../speedZones'

const HALVES: [number, number][] = [
  [1, 100],
  [2, 3700],
]
const WALK: ZonePart = { metres: [10, 0, 0, 0, 0], trackedMs: 10_000 }
const LOST: ZonePart = { metres: [0, 0, 0, 0, 0], trackedMs: 0 }

/** Parts of ten seconds, walking unless told otherwise. */
const stretch = (
  seconds: number,
  part: (at: number) => Partial<ZonePart> = () => ({}),
  more: Partial<ZoneStretch> = {}
): ZoneStretch => ({
  period: 1,
  startMs: 0,
  lengthMs: seconds * 1000,
  parts: Array.from({ length: Math.ceil(seconds / 10) }, (_, i) => ({
    ...WALK,
    ...part(i * 10),
  })),
  ...more,
})
const drawn = (of: ReturnType<typeof zoneTimeline>) =>
  of.points.filter((point): point is ZonePoint => !!point.metres)

describe('zoneTimeline', () => {
  it('has the five minutes around every ten seconds, or the nearest', () => {
    const { points, end } = zoneTimeline([stretch(604)], [])
    expect(points[0]).toMatchObject({
      x: 0,
      label: '00:00 – 05:00',
      total: 300,
      metres: [300, 0, 0, 0, 0],
      shares: [100, 0, 0, 0, 0],
    })
    const labels = drawn(zoneTimeline([stretch(604)], [])).map(of => of.label)
    // Up to 2:30 there is no other.
    expect(labels.indexOf('00:10 – 05:10')).toBe(16)
    expect(points[16]?.x).toBeCloseTo(2.5 + 1 / 6)
    expect(labels[30]).toBe('02:30 – 07:30')
    expect(labels.indexOf('05:00 – 10:00')).toBe(45)
    // The areas reach the end, which no ten seconds fall on.
    expect(points.at(-1)).toMatchObject({ x: end, label: '05:00 – 10:00' })
    expect(end).toBeCloseTo(604 / 60)
  })

  it('has no peak at the end that five minutes do not have', () => {
    const sprint = (at: number) =>
      at >= 580 ? { metres: [0, 0, 0, 0, 80] as never } : {}
    const points = drawn(zoneTimeline([stretch(600, sprint)], []))
    expect(points.at(-1)?.metres).toEqual([280, 0, 0, 0, 160])
    expect(Math.max(...points.map(of => of.total))).toBe(440)
  })

  it('holds a whole sprint across a mark of five minutes', () => {
    const sprint = (at: number) =>
      at === 290 || at === 300 ? { metres: [0, 0, 0, 0, 80] as never } : {}
    const points = drawn(zoneTimeline([stretch(900, sprint)], []))
    expect(Math.max(...points.map(of => of.metres[4]!))).toBe(160)
    // The outline is all of the five minutes.
    for (const { total, metres } of points)
      expect(total).toBe(metres.reduce((a, b) => a + b))
  })

  it('meets at half-time without joining, on the clock of each half', () => {
    const timeline = zoneTimeline(
      [stretch(47 * 60), stretch(48 * 60, undefined, { period: 2 })],
      HALVES
    )
    expect(timeline.breaks).toEqual([47])
    expect(timeline.end).toBe(95)
    const at = timeline.points.findIndex(of => !of.metres)
    expect(timeline.points[at]).toEqual({ x: 47 })
    expect(timeline.points[at - 1]).toMatchObject({
      x: 47,
      label: '42:00 – 45+2:00',
    })
    expect(timeline.points[at + 1]).toMatchObject({
      x: 47,
      label: '45:00 – 50:00',
    })
    expect(timeline.ticks.map(({ x, label }) => [x, label])).toEqual([
      [0, '0′'],
      [15, '15′'],
      [30, '30′'],
      [47, '45′'],
      [62, '60′'],
      [77, '75′'],
      [92, '90′'],
    ])
  })

  it('begins with a substitute, not with a rise from zero', () => {
    const late = (at: number) => (at < 25 * 60 ? LOST : {})
    const points = drawn(
      zoneTimeline([stretch(2700, late, { period: 2 })], HALVES)
    )
    expect(points[0]).toMatchObject({
      x: 25,
      label: '70:00 – 75:00',
      total: 300,
    })
  })

  it('bears up to 5% of lost time, and does not make up for it', () => {
    const lost = (ms: number) => (at: number) =>
      at === 300 || at === 310 ? { ...LOST, trackedMs: 10_000 - ms } : {}
    const some = zoneTimeline([stretch(620, lost(7500))], [])
    expect(some.points.every(of => of.metres)).toBe(true)
    expect(drawn(some)[30]?.total).toBe(280)
    const more = zoneTimeline([stretch(620, lost(7600))], [])
    // Only the windows with both of them.
    expect([...new Set(drawn(more).map(of => of.label))]).toEqual([
      '00:00 – 05:00',
      '00:10 – 05:10',
      '05:10 – 10:10',
      '05:20 – 10:20',
    ])
  })

  it('has a gap as long as the time that was lost', () => {
    // A CSV without periods, whose players leave at half-time.
    const off = (at: number) => (at >= 2700 && at < 3600 ? LOST : {})
    const { points } = zoneTimeline([stretch(6300, off)], [])
    const at = points.findIndex(of => !of.metres)
    // Five per cent of the last five minutes may be lost.
    expect(points[at - 1]?.x).toBeCloseTo(45 + 1 / 6)
    expect(points[at + 1]?.x).toBeCloseTo(60 - 1 / 6)
    expect(points.filter(of => !of.metres)).toHaveLength(1)
    for (const [i, of] of points.entries())
      expect(of.x).toBeGreaterThanOrEqual(points[i - 1]?.x ?? 0)
  })

  it('shows the chosen time only, with closer marks', () => {
    const { points, ticks, end } = zoneTimeline(
      [stretch(900, undefined, { period: 2, startMs: 900_000 })],
      HALVES
    )
    expect(points[0]).toMatchObject({ x: 0, label: '60:00 – 65:00' })
    expect(points.at(-1)).toMatchObject({ x: 15, label: '70:00 – 75:00' })
    expect(ticks).toEqual([
      { x: 0, label: '60′' },
      { x: 5, label: '65′' },
      { x: 10, label: '70′' },
      { x: 15, label: '75′' },
    ])
    expect(end).toBe(15)
  })

  it('has no share of nothing', () => {
    const still = () => ({ metres: LOST.metres })
    const [point] = drawn(zoneTimeline([stretch(300, still)], []))
    expect(point).toMatchObject({ total: 0, shares: null })
  })

  it('is empty below five minutes, also with a short last part', () => {
    expect(zoneTimeline([], []).isEmpty).toBe(true)
    expect(zoneTimeline([stretch(299)], []).isEmpty).toBe(true)
    expect(zoneTimeline([stretch(300)], []).isEmpty).toBe(false)
    expect(zoneTimeline([stretch(600, () => LOST)], []).isEmpty).toBe(true)
  })
})
