import { describe, expect, it } from 'vitest'
import type { Annotation, FifaRowKind, TeamSide } from '@/lib/bindings'
import { fifaTrackGroups, teamColor } from './fifaRowFilter'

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
    const home = phase('build-h', 'home', 'In Possession', 'BUILD UP')
    const mine = annotation('mine', { category: 'Attack', team: 'away' })
    expect(teamColor(home, undefined)).toBe('#EF4444')
    expect(teamColor(mine, undefined)).toBe('#3B82F6')
    // A clip without a team, one team chosen.
    expect(teamColor({ team: null }, undefined)).toBeNull()
    expect(teamColor(mine, 'away')).toBeNull()
  })

  it('puts each FIFA kind’s rows after the one before', () => {
    const groups = fifaTrackGroups([
      fifa('eve', 'player', 'home', 'Reds', '7 Eve'),
      fifa('corner', 'event', 'home', 'CORNER'),
      phase('press', 'away', 'Out of Possession', 'PRESS'),
      annotation('mine', { category: 'Attack' }),
    ])
    expect(groups.map(group => group.label)).toEqual([
      'Attack',
      'PRESS',
      'CORNER',
      '7 Eve',
    ])
  })
})
