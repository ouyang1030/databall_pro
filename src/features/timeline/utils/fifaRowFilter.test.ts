import { describe, expect, it } from 'vitest'
import type { TeamSide } from '@/lib/bindings'
import {
  ALL_TEAMS,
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
    expect(resolveFifaRowFilter(rows, sides, undefined)).toEqual({
      kind: 'phase',
      team: ALL_TEAMS,
      rows: { phase: 3, event: 2, player: 2 },
      teams: [
        { code: 'XB', side: 'home' },
        { code: 'XA', side: 'away' },
      ],
    })
  })

  it('keeps a stored choice while the rows still fit it', () => {
    const view = resolveFifaRowFilter(rows, sides, {
      kind: 'player',
      team: 'XA',
    })
    expect([view.kind, view.team, view.rows]).toEqual([
      'player',
      'XA',
      { phase: 2, event: 2, player: 1 },
    ])
  })

  it('falls back to a kind with rows and both teams', () => {
    const view = resolveFifaRowFilter(['XA_THROW IN', 'KICK OFF'], new Map(), {
      kind: 'phase',
      team: 'ZZ',
    })
    expect([view.kind, view.team]).toEqual(['event', ALL_TEAMS])
    expect(view.teams).toEqual([{ code: 'XA', side: null }])
  })
})
