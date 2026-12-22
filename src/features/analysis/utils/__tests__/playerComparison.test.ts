import { describe, expect, it } from 'vitest'
import i18n from '@/i18n/config'
import type { TrackedPlayer } from '@/lib/bindings'
import { NO_FILTER } from '@/features/timeline/utils/timelineFilter'
import { mockAnalysis } from '@/test/mocks'
import {
  compareConditions,
  conditionText,
  difference,
  matchesPlayer,
  numberedName,
  playerList,
  playerNames,
  type Player,
} from '../playerComparison'
import type { PlayerConditions } from '../playerScopes'

const t = i18n.t.bind(i18n)
const analysis = (
  players: { playerId: string; name: string; jersey: number | null }[] = []
) => ({
  ...mockAnalysis,
  teams: [
    { teamId: 'h', side: 'Home', name: 'Reds' },
    { teamId: 'a', side: 'Away', name: 'Blues' },
  ],
  players: players.map(p => ({ ...p, teamId: 'h', side: 'home' as const })),
})
const tracked = (
  playerId: string,
  teamId: string,
  side: TrackedPlayer['side']
): TrackedPlayer => ({ playerId, teamId, side })

describe('the players', () => {
  it('go by team, number and name, the home team first', () => {
    const list = playerList(
      [
        tracked('a1', 'a', 'away'),
        tracked('x', 'x', null),
        tracked('h3', 'h', 'home'),
        tracked('h2', 'h', 'home'),
        tracked('h1', 'h', 'home'),
      ],
      analysis([
        { playerId: 'h1', name: 'Örn', jersey: 11 },
        { playerId: 'h2', name: 'Bea', jersey: 2 },
        { playerId: 'h3', name: 'Ana', jersey: null },
      ])
    )
    // Without a name the ID stands for it.
    expect(list.map(numberedName)).toEqual([
      '2 Bea',
      '11 Örn',
      'Ana',
      'a1',
      'x',
    ])
    expect(list.every(p => !p.isAmbiguous)).toBe(true)
  })

  it('carry the ID where a team-mate has the same name and number', () => {
    const same = { name: 'Ana', jersey: 10 }
    const list = playerList(
      [
        tracked('h1', 'h', 'home'),
        tracked('h2', 'h', 'home'),
        tracked('h3', 'a', 'away'),
      ],
      analysis(['h1', 'h2', 'h3'].map(playerId => ({ playerId, ...same })))
    )
    expect(list.map(p => p.name)).toEqual(['Ana (h1)', 'Ana (h2)', 'Ana'])
  })

  it('are ambiguous where another team has the ID', () => {
    const list = playerList(
      [
        tracked('7', 'h', 'home'),
        tracked('7', 'a', 'away'),
        tracked('8', 'a', 'away'),
      ],
      null
    )
    expect(list.map(p => [p.key, p.isAmbiguous])).toEqual([
      ['h__7', true],
      ['a__7', true],
      ['a__8', false],
    ])
  })

  it('are found by the start of the number or any part of the name', () => {
    const player = { jersey: 17, name: 'José Núñez' }
    for (const query of ['', '1', '17', 'nunez', 'JOSE', 'nú 17', ' jos '])
      expect(matchesPlayer(player, query), query).toBe(true)
    for (const query of ['7', '18', 'ana', 'jose 18'])
      expect(matchesPlayer(player, query), query).toBe(false)
    expect(matchesPlayer({ jersey: null, name: '吴辰' }, '吴')).toBe(true)
    expect(matchesPlayer({ jersey: null, name: '吴辰' }, '7')).toBe(false)
  })

  it('are named as shortly as tells them apart', () => {
    const player = (name: string, jersey: number, teamId: string): Player => ({
      key: `${teamId}${jersey}${name}`,
      playerId: name,
      teamId,
      side: null,
      name,
      jersey,
      isAmbiguous: false,
    })
    const names = (a: Player, b: Player) => playerNames(a, b, p => p.teamId)
    expect(names(player('Ana', 7, 'h'), player('Eve', 7, 'a'))).toEqual([
      'Ana',
      'Eve',
    ])
    expect(names(player('Ana', 7, 'h'), player('Ana', 9, 'h'))).toEqual([
      '7 Ana',
      '9 Ana',
    ])
    expect(names(player('Ana', 7, 'h'), player('Ana', 7, 'a'))).toEqual([
      'h 7 Ana',
      'a 7 Ana',
    ])
  })
})

describe('the conditions', () => {
  const press = { source: null, path: ['Press'] }
  const build = { source: 'phase' as const, path: ['Build', 'Short'] }
  const pass = { source: 'event' as const, path: ['Pass'] }
  const left = { group: 'Side', text: 'left' }
  const conditions = (
    filter: Partial<PlayerConditions['filter']> = {},
    more: Partial<PlayerConditions> = {}
  ): PlayerConditions => ({
    filter: { ...NO_FILTER, ...filter },
    sources: [null],
    annotated: false,
    crop: null,
    ...more,
  })
  const compare = (
    a: PlayerConditions,
    b: PlayerConditions,
    side: 'home' | 'away' | null = 'home'
  ) => compareConditions(a, b, side, analysis(), t)

  it('are the same where nothing that limits the player differs', () => {
    const whole = conditions()
    for (const other of [
      conditions({ time: 'all' }),
      // Not used until asked for.
      conditions({ codes: [press] }),
      // The own team limits nothing.
      conditions({ team: 'home' }),
      conditions({}, { sources: ['event'] }),
    ])
      expect(compare(whole, other).isSame).toBe(true)
    expect(compare(whole, conditions({ team: 'away' })).isSame).toBe(false)
    expect(compare(whole, conditions({ team: 'home' }), null).isSame).toBe(
      false
    )
    // The order of the choices is none of the data's.
    const both = (codes: (typeof press | typeof build)[]) =>
      conditions({ codes }, { annotated: true })
    expect(compare(both([press, build]), both([build, press])).isSame).toBe(
      true
    )
    // A code counts where it comes from, whatever else is shown.
    const inPress = conditions({ codes: [press] }, { annotated: true })
    expect(
      compare(inPress, { ...inPress, sources: [null, 'phase'] }).isSame
    ).toBe(true)
    expect(compare(inPress, { ...inPress, sources: ['phase'] }).isSame).toBe(
      false
    )
  })

  it('are named by what sets them apart', () => {
    const names = (a: PlayerConditions, b: PlayerConditions) =>
      compare(a, b).names
    expect(
      names(conditions({ time: 'fh' }), conditions({ time: 'sh' }))
    ).toEqual(['First half', 'Second half'])
    const annotated = { annotated: true }
    const inPress = conditions({ time: 'fh', codes: [press] }, annotated)
    expect(
      names(inPress, conditions({ time: 'fh', codes: [build] }, annotated))
    ).toEqual(['Press', 'FIFA phases: Build › Short'])
    // Without annotations it is the time.
    expect(names(conditions({ time: 'fh' }), inPress)).toEqual([
      'First half',
      'Press',
    ])
    expect(
      names(conditions({ time: 'sh', codes: [build] }, annotated), inPress)
    ).toEqual(['Second half, FIFA phases: Build › Short', 'First half, Press'])
    // A code says where it comes from, a qualifier does not.
    expect(
      names(
        inPress,
        conditions(
          { time: 'fh', codes: [pass] },
          { annotated: true, sources: [null, 'event'] }
        )
      )
    ).toEqual(['Press', 'FIFA events: Pass'])
    const onLeft = conditions({ qualifiers: [left] }, annotated)
    expect(names(onLeft, { ...onLeft, sources: [null, 'event'] })).toEqual([
      'My annotations',
      'My annotations, FIFA events',
    ])
    expect(names(conditions({}, { crop: [100, 200] }), conditions())).toEqual([
      'Video frames 100–200',
      'Full Match',
    ])
    expect(names(conditions(), conditions({ team: 'away' }))).toEqual([
      'Both teams',
      'Away (Blues)',
    ])
  })

  it('read as one line', () => {
    const text = (of: PlayerConditions) => conditionText(of, analysis(), t)
    expect(text(conditions())).toBe('Full Match')
    expect(
      text(
        conditions(
          { team: 'home', time: 'sh', codes: [press], sources: [null] },
          { annotated: true, crop: [1, 2] }
        )
      )
    ).toBe('Home (Reds), Second half, Press, Video frames 1–2')
    expect(
      text(
        conditions(
          { qualifiers: [left], sources: ['phase'] },
          { annotated: true, sources: ['phase'] }
        )
      )
    ).toBe('Full Match, Side: left, FIFA phases')
    // What is chosen without effect is left out.
    expect(text(conditions({ codes: [press] }))).toBe('Full Match')
  })
})

it('subtracts only what was measured on both sides', () => {
  expect(difference(115, 120)).toBe(5)
  expect(difference(0, 0)).toBe(0)
  expect(difference(null, 3)).toBeNull()
  expect(difference(3, undefined)).toBeNull()
})
