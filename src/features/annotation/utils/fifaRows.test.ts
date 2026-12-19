import { describe, expect, it } from 'vitest'
import type { ProviderAnalysisPlayer } from '@/lib/bindings'
import { fifaRowKind, fifaRowTeam, fifaTeamSides } from './fifaRows'

// The cases of `rows_are_classified_by_their_names` in
// `parsers/fifa_timeline.rs`: the import and the Timeline must agree.
describe('fifaRowKind', () => {
  it('reads a row kind from its name as the import does', () => {
    expect(fifaRowKind(' AAA_ build  up ')).toBe('phase')
    expect(fifaRowKind('AAA_10 Some Player')).toBe('player')
    expect(fifaRowKind('AAA_THROW IN')).toBe('event')
    expect(fifaRowKind('AAA_10')).toBe('event')
    expect(fifaRowKind('KICK OFF')).toBe('event')
  })

  it('reads the team code before the underscore', () => {
    expect(fifaRowTeam(' AAA_ build  up ')).toBe('AAA')
    expect(fifaRowTeam('KICK OFF')).toBeNull()
    expect(fifaRowTeam('_PRESS')).toBeNull()
  })
})

describe('fifaTeamSides', () => {
  const player = (
    side: string,
    jersey: number,
    name: string
  ): ProviderAnalysisPlayer => ({
    playerId: `${side}${jersey}`,
    teamId: side,
    side,
    name,
    jersey,
  })
  const roster = [
    player('Home', 10, 'Ana Lopez'),
    player('Home', 4, 'Cleo Díaz'),
    player('Away', 10, 'Dana Kim'),
    player('Away', 7, 'Eve Park'),
  ]

  it('gives each code the side most of its player rows match', () => {
    const sides = fifaTeamSides(
      [
        'XA_10 Ana Lopez',
        // No word in common: no vote, the code's other rows decide.
        'XA_4 Cléo Diaz',
        'XA_PRESS',
        'XB_10 Dana Kim',
        'XB_7 E. Park',
        'KICK OFF',
      ],
      roster
    )
    expect([...sides]).toEqual([
      ['XA', 'home'],
      ['XB', 'away'],
    ])
  })

  it('leaves a code without matching players sideless', () => {
    expect(fifaTeamSides(['XC_99 Nobody'], roster).size).toBe(0)
    expect(fifaTeamSides(['XA_10 Ana Lopez'], []).size).toBe(0)
  })
})
