import { expect, test } from 'vitest'
import { mockAnnotation } from '@/test/mocks'
import {
  NO_FILTER,
  storedTimelineFilter,
} from '@/features/timeline/utils/timelineFilter'
import { timeWindow } from '@/features/timeline/utils/matchTime'
import {
  playerRanges,
  playerScopes,
  type PlayerConditions,
} from '../playerScopes'
import { inTimeRanges } from '../analysisRanges'
import { spatialDensity } from '../kde'

const conditions: PlayerConditions = {
  filter: {
    ...NO_FILTER,
    time: '0-15',
    codes: [{ source: null, path: ['Build'] }],
  },
  sources: [null],
  annotated: true,
  crop: null,
}
const clip = {
  ...mockAnnotation,
  team: null,
  category: 'Build',
  startFrame: 898,
  endFrame: 908,
}
const scope = (c: PlayerConditions, clips: (typeof clip)[]) =>
  playerScopes(
    c,
    null,
    clips,
    x => x + 5,
    [
      [1, 5],
      [2, 3005],
    ],
    [0, 6000]
  )

test('counts starts once and splits exposure at an observed data-clock boundary', () => {
  const next = storedTimelineFilter({ ...conditions.filter, time: '15-30' })!
  const first = scope(conditions, [clip])
  const second = scope({ ...conditions, filter: next }, [clip])
  expect(first.union).toEqual([[903, 905]])
  expect(second.union).toEqual([[905, 913]])
  expect(inTimeRanges(first.union, 905)).toBe(false)
  expect(inTimeRanges(second.union, 905)).toBe(true)
  expect(timeWindow([[1, 0]], 'fh')).toEqual([0, 0])
  expect(
    timeWindow(
      [
        [1, 5],
        [2, 3005],
      ],
      '30-45'
    )
  ).toEqual([1805, 3005])
})
test('unions independently and keeps empty scopes empty', () => {
  const result = scope(conditions, [
    clip,
    { ...clip, subcategory: 'Other', startFrame: 899 },
  ])
  expect(result.union).toEqual([[903, 905]])
  expect(result.overlap).toBe(true)
  expect(scope(conditions, []).union).toEqual([])
  const away = { ...conditions.filter, team: 'away' as const }
  expect(scope({ ...conditions, filter: away }, [clip]).union).toEqual([])
  expect(scope({ ...conditions, crop: [899, 900] }, [clip]).union).toEqual([
    [904, 905],
  ])
})
test('takes the chosen sources together, each in rows of its own', () => {
  const fifa = {
    ...clip,
    startFrame: 902,
    endFrame: 912,
    coderId: 'FIFA',
    schemeVersion: 'FIFA-phase-v2',
  }
  const all: PlayerConditions = {
    ...conditions,
    filter: { ...NO_FILTER, codes: [] },
  }
  const of = (sources: PlayerConditions['sources']) =>
    scope({ ...all, sources }, [clip, fifa])
  expect(of([null]).union).toEqual([[903, 913]])
  expect(of(['phase']).union).toEqual([[907, 917]])
  const both = of([null, 'phase'])
  expect(both.union).toEqual([[903, 917]])
  expect(both.rows.map(row => row.source)).toEqual([null, 'phase'])
  expect(both.overlap).toBe(true)
})
test('equal corner and central durations retain equal probability', () => {
  const grid = Array<number>(210 * 136).fill(0)
  grid[0] = 1
  grid[68 * 210 + 105] = 1
  const a = spatialDensity(grid, 3)!
  expect(a.reduce((n, v) => n + v, 0)).toBeCloseTo(1, 10)
  expect(a.reduce((n, v, i) => n + (i % 210 < 40 ? v : 0), 0)).toBeCloseTo(
    0.5,
    10
  )
  expect(
    spatialDensity(
      grid.map(x => 2 * x),
      3
    )
  ).toEqual(a)
})

test('takes a player’s own and unassigned clips, and skips those without a length', () => {
  const clips = [
    { ...clip, team: 'home' as const, startFrame: 10, endFrame: 20 },
    { ...clip, team: 'away' as const, startFrame: 30, endFrame: 40 },
    { ...clip, team: null, startFrame: 50, endFrame: 60 },
    { ...clip, team: null, startFrame: 70, endFrame: 70 },
    { ...clip, team: 'home' as const, startFrame: 80, endFrame: null },
  ]
  const of = (side: 'home' | 'away' | null) =>
    playerScopes(
      { ...conditions, filter: { ...conditions.filter, time: 'all' } },
      side,
      clips,
      x => x,
      [],
      [0, 100]
    )
  expect(of('home').union).toEqual([
    [10, 20],
    [50, 60],
  ])
  expect(of('home').skipped).toBe(2)
  expect(of('away').union).toEqual([
    [30, 40],
    [50, 60],
  ])
  // A player of unknown side has the unassigned clips alone.
  expect(of(null).union).toEqual([[50, 60]])
  expect(of('home').overlap).toBe(false)
})

test('gives all of the data, a part of it, or none', () => {
  const clock = {
    at: (x: number) => x + 5,
    starts: [
      [1, 5],
      [2, 3005],
    ] as [number, number][],
  }
  const ranges = (
    filter: Partial<PlayerConditions['filter']>,
    annotated = false
  ) =>
    playerRanges(
      { ...conditions, annotated, filter: { ...conditions.filter, ...filter } },
      'home',
      [clip],
      clock
    )
  expect(ranges({ time: 'all' })).toBeNull()
  expect(ranges({ time: '0-15' })).toEqual([[5, 905]])
  expect(ranges({ time: 'all', team: 'away' })).toEqual([])
  expect(ranges({ time: 'all' }, true)).toEqual([[903, 913]])
  expect(ranges({ time: '0-15' }, true)).toEqual([[903, 905]])
  // Up to the last sample, in seconds that stay exact as milliseconds.
  expect(ranges({ time: 'sh' })?.[0]?.[0]).toBe(3005)
  clock.starts.pop()
  expect(ranges({ time: 'fh' })).toEqual([])
})
