import { describe, expect, it } from 'vitest'
import type { Annotation, FifaRowKind, TeamSide } from '@/lib/bindings'
import {
  ALL_TEAMS,
  changedFilter,
  fifaTrackGroups,
  isAnnotationShown,
  resolveTimelineFilter,
  teamColor,
} from './fifaRowFilter'

/** An annotation of a coder, of a team or none. */
function annotation(
  id: string,
  fields: Partial<Annotation> & { category: string }
): Annotation {
  return {
    id,
    projectId: 'project-1',
    subcategory: null,
    label: fields.category,
    startFrame: 0,
    endFrame: 60,
    coderId: 'user',
    schemeVersion: 'v1',
    notes: null,
    qualifiers: [],
    team: null,
    clipPath: null,
    createdAt: '',
    updatedAt: '',
    ...fields,
  }
}

/** A FIFA annotation as the import files it. */
function fifa(
  id: string,
  kind: FifaRowKind,
  team: TeamSide | null,
  category: string,
  subcategory: string | null = null
): Annotation {
  return annotation(id, {
    category,
    subcategory,
    label: kind === 'event' ? category : '',
    coderId: 'FIFA',
    schemeVersion: `FIFA-${kind}-v2`,
    team,
  })
}

const phase = (id: string, team: TeamSide, possession: string, name: string) =>
  fifa(id, 'phase', team, possession, name)

const project = [
  phase('build-h', 'home', 'In Possession', 'BUILD UP'),
  phase('build-a', 'away', 'In Possession', 'BUILD UP'),
  phase('press-a', 'away', 'Out of Possession', 'PRESS'),
  fifa('throw-a', 'event', 'away', 'THROW IN'),
  fifa('kick', 'event', null, 'KICK OFF'),
  fifa('ana', 'player', 'away', 'Blues', '10 Ana'),
  fifa('eve', 'player', 'home', 'Reds', '7 Eve'),
]

describe('the Timeline’s row filter', () => {
  it('shows FIFA rows of the kind, and every annotation by its team', () => {
    const mine = annotation('mine', { category: 'Attack', team: 'away' })
    const free = annotation('free', { category: 'Attack' })
    expect(isAnnotationShown(project[2]!, 'phase', 'away')).toBe(true)
    expect(isAnnotationShown(project[2]!, 'phase', 'home')).toBe(false)
    expect(isAnnotationShown(project[2]!, 'event', ALL_TEAMS)).toBe(false)
    // Without a team: shown for either team.
    expect(isAnnotationShown(project[4]!, 'event', 'home')).toBe(true)
    // Yours: whatever FIFA kind shows, by team.
    expect(isAnnotationShown(mine, 'player', 'away')).toBe(true)
    expect(isAnnotationShown(mine, 'player', 'home')).toBe(false)
    expect(isAnnotationShown(free, null, 'home')).toBe(true)
  })

  it('starts with the phases of both teams', () => {
    expect(resolveTimelineFilter(project, { home: 'Reds' }, undefined)).toEqual(
      {
        fifa: { kind: 'phase', rows: { phase: 2, event: 2, player: 2 } },
        teams: { team: ALL_TEAMS, names: { home: 'Reds' } },
        legacyFifa: false,
      }
    )
  })

  it('keeps a stored choice while the annotations still fit it', () => {
    const view = resolveTimelineFilter(
      project,
      {},
      {
        kind: 'player',
        team: 'away',
      }
    )
    expect([view.fifa, view.teams?.team]).toEqual([
      { kind: 'player', rows: { phase: 2, event: 2, player: 1 } },
      'away',
    ])
  })

  it('falls back to a kind with rows, and to both teams without the team', () => {
    const view = resolveTimelineFilter(
      [fifa('throw', 'event', 'home', 'THROW IN'), project[4]!],
      {},
      { kind: 'phase', team: 'away' }
    )
    expect([view.fifa?.kind, view.teams?.team]).toEqual(['event', ALL_TEAMS])
  })

  it('offers the team choice for your annotations too, and only with a team', () => {
    const mine = annotation('mine', { category: 'Attack', team: 'home' })
    expect(resolveTimelineFilter([mine], {}, undefined)).toEqual({
      fifa: null,
      teams: { team: ALL_TEAMS, names: {} },
      legacyFifa: false,
    })
    expect(
      resolveTimelineFilter([{ ...mine, team: null }], {}, undefined).teams
    ).toBeNull()
  })

  it('tells FIFA annotations of the first import format apart', () => {
    const legacy = annotation('old', {
      category: 'XA_THROW IN',
      coderId: 'FIFA',
      schemeVersion: 'FIFA-timeline-v1',
    })
    expect(resolveTimelineFilter([legacy], {}, undefined)).toEqual({
      fifa: null,
      teams: null,
      legacyFifa: true,
    })
  })

  it('remembers what shows, with the change', () => {
    const view = resolveTimelineFilter(project, {}, undefined)
    expect(changedFilter(view, { team: 'home' })).toEqual({
      kind: 'phase',
      team: 'home',
    })
    // The team choice without FIFA rows keeps a kind for when they come.
    expect(
      changedFilter({ fifa: null, teams: null }, { team: 'away' })
    ).toEqual({ kind: 'phase', team: 'away' })
  })
})

describe('FIFA rows on the Timeline', () => {
  it('lists the other rows first, then the phases in FIFA order', () => {
    const groups = fifaTrackGroups([
      phase('press', 'home', 'Out of Possession', 'PRESS'),
      phase('final', 'away', 'In Possession', 'FINAL THIRD'),
      phase('build-a', 'home', 'In Possession', 'BUILD UP'),
      phase('build-b', 'away', 'In Possession', 'BUILD UP'),
      phase('block', 'away', 'Out of Possession', 'BLOCK'),
      annotation('mine', { category: 'Attacking', subcategory: 'Build up' }),
      // The first import format: a plain row.
      annotation('old', {
        category: 'XA_THROW IN',
        coderId: 'FIFA',
        schemeVersion: 'FIFA-timeline-v1',
      }),
    ])
    expect(
      groups.map(group => [group.label, group.items.map(item => item.id)])
    ).toEqual([
      ['Attacking', ['mine']],
      ['XA_THROW IN', ['old']],
      ['BUILD UP', ['build-a', 'build-b']],
      ['FINAL THIRD', ['final']],
      ['PRESS', ['press']],
      ['BLOCK', ['block']],
    ])
  })

  it('keeps FIFA’s events by type, apart from a row of the same name', () => {
    const groups = fifaTrackGroups([
      fifa('throw-a', 'event', 'home', 'THROW IN'),
      fifa('throw-b', 'event', 'away', 'THROW IN'),
      fifa('corner', 'event', 'away', 'CORNER'),
      fifa('kick', 'event', null, 'KICK OFF'),
      annotation('mine', { category: 'KICK OFF' }),
    ])
    expect(
      groups.map(group => [
        group.key,
        group.label,
        group.items.map(item => item.id),
      ])
    ).toEqual([
      ['KICK OFF', 'KICK OFF', ['mine']],
      ['FIFA:event:CORNER', 'CORNER', ['corner']],
      ['FIFA:event:KICK OFF', 'KICK OFF', ['kick']],
      ['FIFA:event:THROW IN', 'THROW IN', ['throw-a', 'throw-b']],
    ])
  })

  it('names players as their buttons do, home first by shirt number', () => {
    const groups = fifaTrackGroups([
      fifa('ana', 'player', 'away', 'Blues', '10 Ana'),
      fifa('eve', 'player', 'home', 'Reds', '7 Eve'),
      fifa('cai', 'player', 'home', 'Reds', '12 Cai'),
      // Same spelling, other team: a row of its own.
      fifa('eve-b', 'player', 'away', 'Blues', '7 Eve'),
    ])
    expect(groups.map(group => [group.key, group.label])).toEqual([
      ['FIFA:player:home:7 Eve', '7 Eve'],
      ['FIFA:player:home:12 Cai', '12 Cai'],
      ['FIFA:player:away:7 Eve', '7 Eve'],
      ['FIFA:player:away:10 Ana', '10 Ana'],
    ])
  })

  it('groups the other rows as the switch says, FIFA’s as before', () => {
    const groups = fifaTrackGroups(
      [
        annotation('mine', {
          category: 'In Possession',
          subcategory: 'BUILD UP',
        }),
        phase('fifa', 'home', 'In Possession', 'BUILD UP'),
      ],
      'subcategory'
    )
    expect(groups.map(group => [group.key, group.label])).toEqual([
      ['BUILD UP', 'BUILD UP'],
      ['FIFA:phase:BUILD UP', 'BUILD UP'],
    ])
  })

  it('colors clips with a team by their team only while both teams show', () => {
    const view = resolveTimelineFilter(project, {}, undefined)
    const mine = annotation('mine', { category: 'Attack', team: 'away' })
    expect(teamColor(project[0]!, view.teams)).toBe('#EF4444')
    expect(teamColor(mine, view.teams)).toBe('#3B82F6')
    // A clip without a team, one team chosen, no team choice.
    expect(teamColor(project[4]!, view.teams)).toBeNull()
    expect(teamColor(mine, { team: 'away', names: {} })).toBeNull()
    expect(teamColor(mine, null)).toBeNull()
  })
})
