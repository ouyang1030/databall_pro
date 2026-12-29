import { describe, expect, it } from 'vitest'
import type { Annotation, TeamSide } from '@/lib/bindings'
import { NO_FILTER } from '@/features/timeline/utils/timelineFilter'
import { mockAnnotation } from '@/test/mocks'
import {
  eventMoment,
  eventScope,
  eventSide,
  matchClock,
  type DataClock,
  type EventConditions,
} from '../eventScope'

/** Ten frames a second, the data starting 5 s before the video. */
const clock: DataClock = {
  at: frame => frame / 10 + 5,
  starts: [
    [1, 0],
    [2, 3600],
  ],
  ends: [2700, 6300],
}

function clip(
  team: TeamSide | null,
  start: number,
  end: number | null,
  category = 'Block'
): Annotation {
  return {
    ...mockAnnotation,
    id: `${category} ${team} ${start}`,
    team,
    category,
    label: '',
    startFrame: (start - 5) * 10,
    endFrame: end === null ? null : (end - 5) * 10,
  }
}

const conditions = (
  relation: EventConditions['relation'],
  team?: TeamSide
): EventConditions => ({
  filter: {
    ...NO_FILTER,
    codes: [{ source: null, path: ['Block'] }],
    ...(team ? { team } : {}),
  },
  sources: [null],
  annotated: true,
  relation,
})

const clips = [
  clip('home', 10, 20),
  clip('away', 30, 40),
  clip(null, 50, 60),
  clip('away', 70, 80, 'Press'),
]
/** The sides that get through at each clip. */
const through = (of: EventConditions) => {
  const { includes } = eventScope(of, clips, clock)
  return [15, 35, 55, 75].map(time =>
    ([null, 'home', 'away'] as const).filter(side => includes(side, time))
  )
}

describe('eventSide', () => {
  it('reads the roster and leaves an event without a team without one', () => {
    const teams = [{ teamId: '7', side: 'Away', name: 'Blues' }]
    expect(eventSide({ teamSide: 'Home', teamId: '7' }, teams)).toBe('home')
    expect(eventSide({ teamSide: null, teamId: '7' }, teams)).toBe('away')
    expect(eventSide({ teamSide: null, teamId: null }, teams)).toBeNull()
    expect(eventSide({ teamSide: null, teamId: '9' }, teams)).toBeNull()
  })
})

describe('eventScope', () => {
  it('pairs each event with the annotations of the team the relation names', () => {
    expect(through(conditions('own'))).toEqual([
      ['home'],
      ['away'],
      [null, 'home', 'away'],
      [],
    ])
    expect(through(conditions('opponent'))).toEqual([
      ['away'],
      ['home'],
      [],
      [],
    ])
    expect(through(conditions('both'))).toEqual([
      ['home', 'away'],
      ['home', 'away'],
      [null, 'home', 'away'],
      [],
    ])
  })

  it('keeps the chosen team’s events, whichever team the annotations are of', () => {
    expect(through(conditions('own', 'home'))).toEqual([
      ['home'],
      [],
      ['home'],
      [],
    ])
    expect(through(conditions('opponent', 'home'))).toEqual([
      [],
      ['home'],
      [],
      [],
    ])
    expect(eventScope(conditions('own', 'home'), clips, clock).counts).toEqual({
      own: 2,
      opponent: 1,
      both: 3,
    })
  })

  it('lets nothing through without a match, and everything while annotations are off', () => {
    const lost = conditions('own')
    lost.filter.codes = [{ source: null, path: ['Gone'] }]
    expect(through(lost)).toEqual([[], [], [], []])
    const whole = { ...conditions('opponent', 'home'), annotated: false }
    expect(through(whole)).toEqual([['home'], ['home'], ['home'], ['home']])
  })

  it('lets no event through without a video clock', () => {
    const { includes } = eventScope(conditions('both'), clips, {
      ...clock,
      at: () => NaN,
    })
    expect(includes('home', 15)).toBe(false)
  })

  it('includes a start and leaves out an end, and counts what covers no time', () => {
    const { includes, skipped, clipsAt } = eventScope(
      conditions('own', 'home'),
      [
        ...clips,
        clip('home', 100, null),
        clip('home', 110, 110),
        clip('away', 120, null),
      ],
      clock
    )
    expect(includes('home', 10)).toBe(true)
    expect(includes('home', 20)).toBe(false)
    expect(skipped).toBe(2)
    expect(clipsAt('home', 10).map(({ id }) => id)).toEqual(['Block home 10'])
    expect(clipsAt('home', 20)).toEqual([])
  })

  it('counts overlapping time once and half-time never', () => {
    const seconds = (
      annotations: Annotation[],
      of = conditions('own', 'home')
    ) => eventScope(of, annotations, clock).seconds
    expect(seconds([clip('home', 10, 20), clip('home', 15, 30)])).toBe(20)
    expect(seconds([clip('home', 2690, 3610)])).toBe(20)
    // Of both teams, the time of either. No time has no frequency.
    expect(seconds(clips, conditions('own'))).toBe(30)
    expect(
      seconds([clip('home', 10, 20), clip('away', 15, 30)], conditions('own'))
    ).toBe(20)
    expect(seconds([])).toBeNull()
    const whole = { ...conditions('own', 'home'), annotated: false }
    expect(seconds([], whole)).toBe(5400)
    expect(seconds([], { ...conditions('own'), annotated: false })).toBe(5400)
    // Without periods nothing says how long was played.
    expect(
      eventScope(whole, [], { ...clock, starts: [], ends: [] }).seconds
    ).toBeNull()
    whole.filter.time = 'sh'
    expect(seconds([], whole)).toBe(2700)
  })
})

describe('matchClock', () => {
  it('counts on from the half, with added time apart', () => {
    expect(matchClock(522, 1, clock.starts)).toBe('08:42')
    expect(matchClock(2770, 1, clock.starts)).toBe('45+1:10')
    expect(matchClock(3600, 2, clock.starts)).toBe('45:00')
    expect(matchClock(6365, 2, clock.starts)).toBe('90+1:05')
    expect(matchClock(6365, 1, [])).toBe('106:05')
  })

  it('loses no second to rounding', () => {
    const start = 3825.64
    // The difference is 299.99999999999955.
    expect(start + 300 - start).toBeLessThan(300)
    const starts: DataClock['starts'] = [
      [1, 0],
      [2, start],
    ]
    expect(matchClock(start + 300, 2, starts)).toBe('50:00')
    expect(matchClock(start + 299.96, 2, starts)).toBe('49:59')
  })
})

it('places an event in the video and keeps its preview inside its half', () => {
  const clock = {
    starts: [
      [1, 100],
      [2, 4000],
    ] as [number, number][],
    ends: [2900, 6800],
  }
  expect(eventMoment(4090, 2, clock, time => time - 100)).toEqual({
    start: 3990,
    end: 3990,
    clock: '46:30',
    bounds: [3900, 6700],
  })
  // Without a video there is only its match clock.
  const { start, clock: shown, bounds } = eventMoment(130, 1, clock, null)
  expect([start, shown, bounds]).toEqual([NaN, '00:30', undefined])
})
