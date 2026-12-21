import { describe, expect, it } from 'vitest'
import type { Annotation, TeamSide } from '@/lib/bindings'
import {
  ALL_TEAMS,
  fifaTeamColor,
  fifaTeamOf,
  fifaTrackGroups,
  isFifaRowShown,
  resolveFifaRowFilter,
} from './fifaRowFilter'

const rows = [
  'XB_BUILD UP',
  'XA_BUILD UP',
  'XA_PRESS',
  'XA_THROW IN',
  'XA_10 Ana',
  'XB_7 Eve',
  'KICK OFF',
]
const sides = new Map<string, TeamSide>([
  ['XA', 'away'],
  ['XB', 'home'],
])

describe('FIFA row filter', () => {
  it('shows a row of the kind and team, and team-less rows for either team', () => {
    expect(isFifaRowShown('XA_PRESS', 'phase', 'XA')).toBe(true)
    expect(isFifaRowShown('XA_PRESS', 'phase', 'XB')).toBe(false)
    expect(isFifaRowShown('XA_PRESS', 'event', ALL_TEAMS)).toBe(false)
    expect(isFifaRowShown('KICK OFF', 'event', 'XB')).toBe(true)
  })

  it('starts with the phases of both teams, the home team listed first', () => {
    expect(
      resolveFifaRowFilter(rows, sides, { home: 'Home FC' }, undefined)
    ).toEqual({
      kind: 'phase',
      team: ALL_TEAMS,
      rows: { phase: 3, event: 2, player: 2 },
      teams: [
        { code: 'XB', side: 'home', name: 'Home FC' },
        { code: 'XA', side: 'away', name: null },
      ],
    })
  })

  it('keeps a stored choice while the rows still fit it', () => {
    const view = resolveFifaRowFilter(
      rows,
      sides,
      {},
      {
        kind: 'player',
        team: 'XA',
      }
    )
    expect([view.kind, view.team, view.rows]).toEqual([
      'player',
      'XA',
      { phase: 2, event: 2, player: 1 },
    ])
  })

  it('falls back to a kind with rows and both teams', () => {
    const view = resolveFifaRowFilter(
      ['XA_THROW IN', 'KICK OFF'],
      new Map(),
      { home: 'Home FC' },
      { kind: 'phase', team: 'ZZ' }
    )
    expect([view.kind, view.team]).toEqual(['event', ALL_TEAMS])
    // A code of no known side is listed as itself, without a team name.
    expect(view.teams).toEqual([{ code: 'XA', side: null, name: null }])
  })
})

/** A FIFA row's annotation, filed as the import files it, or another coder's. */
function annotation(
  id: string,
  label: string,
  coderId = 'FIFA',
  category = label,
  subcategory: string | null = null
): Annotation {
  return {
    id,
    projectId: 'project-1',
    category,
    subcategory,
    label,
    startFrame: 0,
    endFrame: 60,
    coderId,
    schemeVersion: 'FIFA-timeline-v1',
    notes: null,
    qualifiers: [],
    clipPath: null,
    createdAt: '',
    updatedAt: '',
  }
}

describe('FIFA rows on the Timeline', () => {
  const phase = (id: string, team: string, possession: string, name: string) =>
    annotation(id, `${team}_${name}`, 'FIFA', possession, name)

  it('lists other coders first, then the phases in FIFA order', () => {
    const groups = fifaTrackGroups([
      phase('press', 'XA', 'Out of Possession', 'PRESS'),
      phase('final', 'XB', 'In Possession', 'FINAL THIRD'),
      phase('build-a', 'XA', 'In Possession', 'BUILD UP'),
      phase('build-b', 'XB', 'In Possession', 'BUILD UP'),
      phase('block', 'XB', 'Out of Possession', 'BLOCK'),
      annotation('mine', 'Build up', 'user', 'Attacking', 'Build up'),
    ])
    expect(
      groups.map(group => [group.label, group.items.map(item => item.id)])
    ).toEqual([
      ['Attacking', ['mine']],
      ['BUILD UP', ['build-a', 'build-b']],
      ['FINAL THIRD', ['final']],
      ['PRESS', ['press']],
      ['BLOCK', ['block']],
    ])
  })

  it('keeps FIFA’s other rows by name, apart from a row of the same name', () => {
    const groups = fifaTrackGroups([
      annotation('throw', 'XA_THROW IN'),
      annotation('kick', 'KICK OFF'),
      annotation('mine', 'KICK OFF', 'user'),
    ])
    expect(groups.map(group => [group.key, group.label])).toEqual([
      ['KICK OFF', 'KICK OFF'],
      ['FIFA:KICK OFF', 'KICK OFF'],
      ['FIFA:THROW IN', 'THROW IN'],
    ])
  })

  it('holds both teams’ events of a type in one row', () => {
    const groups = fifaTrackGroups([
      annotation('a', 'XA_THROW IN'),
      annotation('b', 'XB_THROW IN'),
      annotation('c', 'XB_CORNER'),
    ])
    expect(
      groups.map(group => [group.label, group.items.map(item => item.id)])
    ).toEqual([
      ['CORNER', ['c']],
      ['THROW IN', ['a', 'b']],
    ])
  })

  it('names players without their team code, home first by shirt number', () => {
    const names = ['XA_10 Ana', 'XB_7 Eve', 'XB_2 Cai', 'XC_5 Zed']
    const { teams } = resolveFifaRowFilter(names, sides, {}, undefined)
    const groups = fifaTrackGroups(
      names.map(name => annotation(name, name)),
      { teams }
    )
    expect(groups.map(group => [group.key, group.label])).toEqual([
      ['FIFA:XB_2 Cai', '2 Cai'],
      ['FIFA:XB_7 Eve', '7 Eve'],
      ['FIFA:XA_10 Ana', '10 Ana'],
      ['FIFA:XC_5 Zed', '5 Zed'],
    ])
  })

  it('groups the other coders’ rows as the switch says, FIFA’s as before', () => {
    const groups = fifaTrackGroups(
      [
        annotation('mine', 'BUILD UP', 'user', 'In Possession', 'BUILD UP'),
        phase('fifa', 'XA', 'In Possession', 'BUILD UP'),
      ],
      { ownMode: 'subcategory' }
    )
    expect(groups.map(group => [group.key, group.label])).toEqual([
      ['BUILD UP', 'BUILD UP'],
      ['FIFA:BUILD UP', 'BUILD UP'],
    ])
  })

  it('colors FIFA clips by their team only while both teams show', () => {
    const view = resolveFifaRowFilter(rows, sides, {}, undefined)
    expect(fifaTeamColor(annotation('home', 'XB_BUILD UP'), view)).toBe(
      '#EF4444'
    )
    expect(fifaTeamColor(annotation('away', 'XA_PRESS'), view)).toBe('#3B82F6')
    // A row without a team code, another coder's clip, one team chosen, a code
    // the roster does not place, and a project without FIFA rows.
    expect(fifaTeamColor(annotation('kick', 'KICK OFF'), view)).toBeNull()
    expect(
      fifaTeamColor(annotation('mine', 'XA_PRESS', 'user'), view)
    ).toBeNull()
    expect(
      fifaTeamColor(annotation('away', 'XA_PRESS'), { ...view, team: 'XA' })
    ).toBeNull()
    const unplaced = resolveFifaRowFilter(rows, new Map(), {}, undefined)
    expect(fifaTeamColor(annotation('away', 'XA_PRESS'), unplaced)).toBeNull()
    expect(fifaTeamColor(annotation('away', 'XA_PRESS'), null)).toBeNull()
  })
})

describe('the team a FIFA clip names', () => {
  it('lists the team as the row filter does', () => {
    const view = resolveFifaRowFilter(rows, sides, { home: 'Reds' }, undefined)
    expect(fifaTeamOf(annotation('h', 'XB_BUILD UP'), view)).toEqual({
      code: 'XB',
      side: 'home',
      name: 'Reds',
    })
    // A code the roster does not place is named by itself.
    expect(fifaTeamOf(annotation('x', 'XC_CORNER'), view)).toEqual({
      code: 'XC',
      side: null,
      name: null,
    })
    expect(fifaTeamOf(annotation('k', 'KICK OFF'), view)).toBeNull()
    expect(fifaTeamOf(annotation('m', 'XA_PRESS', 'user'), view)).toBeNull()
    expect(fifaTeamOf(annotation('h', 'XB_BUILD UP'), null)).toBeNull()
  })
})
