import { describe, expect, it } from 'vitest'
import type { TeamDistanceTimeSeries } from '@/lib/bindings'
import { leadAxis, teamDistances } from '../teamDistances'

const HALVES: [number, number][] = [
  [1, 0],
  [2, 3600],
]
const minutes = (
  period: number,
  count: number,
  home: number,
  away: number
): TeamDistanceTimeSeries[] =>
  Array.from({ length: count }, (_, minute) => [
    { teamId: 'h', side: 'home' as const, period, minute, distanceKm: home },
    { teamId: 'a', side: 'away' as const, period, minute, distanceKm: away },
  ]).flat()

describe('teamDistances', () => {
  it('puts the second half after the first and its added time', () => {
    const { running, spans, ticks, breaks, total } = teamDistances(
      [...minutes(1, 47, 2, 1), ...minutes(2, 45, 1, 2)],
      HALVES
    )
    expect(breaks).toEqual([47])
    expect(running).toHaveLength(93)
    expect(running[0]).toMatchObject({ x: 0, lead: 0 })
    expect(running[47]).toMatchObject({ label: '45+2′', lead: 47 })
    expect(running[48]).toMatchObject({ x: 48, label: '46′', lead: 46 })
    expect(total).toMatchObject({ home: 139, away: 137, lead: 2 })
    expect(ticks).toEqual([
      { x: 0, label: '0′' },
      { x: 15, label: '15′' },
      { x: 30, label: '30′' },
      { x: 47, label: '45′' },
      { x: 62, label: '60′' },
      { x: 77, label: '75′' },
      { x: 92, label: '90′' },
    ])
    // The added time does not run into the second half.
    expect(spans).toHaveLength(19)
    expect(spans[8]).toMatchObject({ x: 40, to: 45, label: '40–45′', lead: 5 })
    expect(spans[9]).toMatchObject({ x: 45, to: 47, label: '45′+', lead: 2 })
    expect(spans[10]).toMatchObject({
      x: 47,
      to: 52,
      label: '45–50′',
      lead: -5,
    })
  })

  it('counts plain minutes without halves and keeps a gap', () => {
    const { running, spans, ticks } = teamDistances(
      [
        ...minutes(0, 1, 1, 0),
        { teamId: 'a', side: 'away', period: 0, minute: 6, distanceKm: 3 },
        // Of no team.
        { teamId: 'x', side: null, period: 0, minute: 1, distanceKm: 9 },
      ],
      []
    )
    expect(running.map(({ lead }) => lead)).toEqual([0, 1, 1, 1, 1, 1, 1, -2])
    expect(spans.map(({ label, lead }) => [label, lead])).toEqual([
      ['0–5′', 1],
      ['5–10′', -3],
    ])
    expect(ticks).toEqual([{ x: 0, label: '0′' }])
  })

  it('is level without data', () => {
    expect(teamDistances([], HALVES).total.lead).toBe(0)
  })
})

describe('leadAxis', () => {
  it('steps round numbers and leaves room for both teams', () => {
    expect(leadAxis([0, 1.9, -0.4]).ticks).toEqual([-1, 0, 1, 2])
    expect(leadAxis([0, 0.3]).ticks).toEqual([-0.1, 0, 0.1, 0.2, 0.3])
    expect(leadAxis([]).ticks).toEqual([-0.05, 0, 0.05])
  })
})
