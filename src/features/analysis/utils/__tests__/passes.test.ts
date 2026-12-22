import { describe, expect, it } from 'vitest'
import type {
  ProviderAnalysisData,
  ProviderAnalysisEvent,
} from '@/lib/bindings'
import { mockAnalysis, mockEvent } from '@/test/mocks'
import {
  followsRoute,
  normalizedBox,
  onPitch,
  passesOf,
  passStats,
  SHORTCUTS,
  ZONES,
  zoneOf,
  type Pass,
  type Point,
  type Route,
  type Zone,
} from '../passes'

const passes = (
  events: Partial<ProviderAnalysisEvent>[],
  data: Partial<ProviderAnalysisData> = {}
) =>
  passesOf({
    ...mockAnalysis,
    ...data,
    events: events.map((event, i) => ({
      ...mockEvent,
      eventId: String(i),
      timestamp: i,
      teamSide: 'home',
      ...event,
    })),
  })

/** A home pass between two points. */
function pass(start: Point | null, end: Point | null): Pass {
  const [made] = passes([{ x: start?.[0] ?? null, y: start?.[1] ?? null, end }])
  return made as Pass
}

describe('zones', () => {
  it('puts every point in one third and one channel, lines included', () => {
    const thirds: Zone[] = ['ownThird', 'middleThird', 'finalThird']
    const channels: Zone[] = [
      'leftWing',
      'leftHalfSpace',
      'centre',
      'rightHalfSpace',
      'rightWing',
    ]
    const of = (zones: Zone[], point: Point) =>
      zones.filter(zone => ZONES[zone].has(point))
    expect([-52.5, -17.5, 17.5, 52.5].map(x => of(thirds, [x, 0]))).toEqual([
      ['ownThird'],
      ['middleThird'],
      ['finalThird'],
      ['finalThird'],
    ])
    expect(
      [34, 20.16, 9.16, -9.16, -20.16, -34].map(y => of(channels, [0, y]))
    ).toEqual([
      ['leftWing'],
      ['leftHalfSpace'],
      ['centre'],
      ['centre'],
      ['rightHalfSpace'],
      ['rightWing'],
    ])
    expect(zoneOf([36, 20.16])).toBe('opponentBox')
    expect(zoneOf([36, 20.17])).toBe('finalThird')
    expect(zoneOf([-40, 0])).toBe('ownBox')
  })

  it('puts a point just beyond a line on it, and none further out', () => {
    expect(onPitch(10, 34.6)).toEqual([10, 34])
    expect(onPitch(-53.5, 0)).toEqual([-52.5, 0])
    expect(onPitch(53.6, 0)).toBeNull()
    expect(onPitch(0, -35.1)).toBeNull()
  })

  it('orders the corners of a drawn area and refuses one without a size', () => {
    expect(normalizedBox([60, 10, 20, -40])).toEqual([20, -34, 52.5, 10])
    expect(normalizedBox([5, 5, 5, 9])).toBeNull()
  })
})

describe('passesOf', () => {
  it('turns both teams to attack right, in time order', () => {
    const [first, second] = passes([
      { timestamp: 9, x: 10, y: 5, end: [20, 6], displacement: [12, 0] },
      {
        timestamp: 3,
        teamSide: 'away',
        x: 10,
        y: 5,
        end: [20, 6],
        displacement: [6, 8],
      },
    ])
    expect(first).toMatchObject({
      side: 'away',
      start: [-10, -5],
      end: [-20, -6],
      length: 10,
      gain: -6,
    })
    expect(second).toMatchObject({ start: [10, 5], end: [20, 6], gain: 12 })
  })

  it('orders passes of one moment by their number', () => {
    const ids = passes([
      { eventId: '10', timestamp: 5 },
      { eventId: '9', timestamp: 5 },
      { eventId: '11', timestamp: 4 },
    ]).map(({ id }) => id)
    expect(ids).toEqual(['11', '9', '10'])
  })

  it('keeps the field’s direction when the attack’s is unknown', () => {
    const [of, nobody] = passes(
      [
        { teamSide: 'away', x: 10, y: 5, displacement: [3, 4] },
        { teamSide: null, x: 1, y: 2 },
      ],
      { homeAttacksRight: false, passOutcomes: 'missing' }
    )
    expect(of).toMatchObject({ start: [10, 5], length: 5, gain: null })
    expect(nobody?.start).toEqual([1, 2])
    // With a direction, a pass of no team has none to be shown in.
    expect(passes([{ teamSide: null, x: 1, y: 2 }])[0]?.start).toBeNull()
  })

  it('takes an offside pass as failed and nothing from a file without outcomes', () => {
    const events = [
      { outcome: true, offside: true },
      { outcome: true },
      { outcome: false },
      { outcome: null },
    ]
    expect(passes(events).map(({ result }) => result)).toEqual([
      'failed',
      'completed',
      'failed',
      'unknown',
    ])
    expect(
      new Set(
        passes(events, { passOutcomes: 'missing' }).map(({ result }) => result)
      )
    ).toEqual(new Set(['unknown']))
  })
})

describe('followsRoute', () => {
  const own: Point = [-30, 0]
  const middle: Point = [0, 0]
  const final: Point = [30, 0]
  const box: Point = [45, 0]

  it('answers the shortcuts by where a pass starts and ends', () => {
    const { leaveOwnThird, enterFinalThird, enterBox, switchWings } = SHORTCUTS
    expect(followsRoute(pass(own, middle), leaveOwnThird)).toBe(true)
    expect(followsRoute(pass(own, own), leaveOwnThird)).toBe(false)
    expect(followsRoute(pass(middle, final), enterFinalThird)).toBe(true)
    expect(followsRoute(pass(final, box), enterFinalThird)).toBe(false)
    expect(followsRoute(pass(final, box), enterBox)).toBe(true)
    expect(followsRoute(pass([0, 30], [0, -30]), switchWings)).toBe(true)
    expect(followsRoute(pass([0, -30], [0, 30]), switchWings)).toBe(true)
    expect(followsRoute(pass([0, 30], [0, 30]), switchWings)).toBe(false)
  })

  it('takes an unknown point only where any will do', () => {
    const route = (end: Route['end']): Route[] => [{ start: null, end }]
    const lost = pass(own, null)
    expect(followsRoute(lost, route(null))).toBe(true)
    expect(
      followsRoute(lost, route({ area: 'finalThird', outside: false }))
    ).toBe(false)
    expect(
      followsRoute(lost, route({ area: 'finalThird', outside: true }))
    ).toBe(false)
  })

  it('keeps a pass played out where it crossed the line', () => {
    const out = pass(middle, [30, 34.6])
    expect(followsRoute(out, SHORTCUTS.enterFinalThird)).toBe(true)
    expect(
      followsRoute(out, [
        { start: null, end: { area: [20, 20, 40, 34], outside: false } },
      ])
    ).toBe(true)
  })
})

describe('passStats', () => {
  const list = passes([
    { outcome: true, displacement: [3, 4] },
    { outcome: true, displacement: [-6, 8] },
    { outcome: false },
    { outcome: null },
  ])

  it('divides by the known outcomes and says how many passes a mean has', () => {
    expect(passStats(list, 'recorded', 120)).toEqual({
      count: 4,
      completed: 2,
      failed: 1,
      unknown: 1,
      rate: 2 / 3,
      length: { value: 7.5, n: 2 },
      gain: { value: -1.5, n: 2 },
      perMinute: 2,
    })
  })

  it('gives no rate where only receptions are recorded, or nothing is known', () => {
    expect(passStats(list, 'received', null)).toMatchObject({
      completed: 2,
      rate: null,
      perMinute: null,
    })
    expect(passStats([], 'recorded', 60)).toMatchObject({
      rate: null,
      length: { value: null, n: 0 },
      perMinute: 0,
    })
  })
})
