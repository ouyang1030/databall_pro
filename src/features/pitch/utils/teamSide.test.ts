import { describe, it, expect } from 'vitest'
import { isAwayTeamId, isHomeTeamId } from './teamSide'

describe('isHomeTeamId', () => {
  it('accepts the lowercase sides the provider import stores', () => {
    // The regression: provider datasets expose `provider_teams.side`, which is
    // lowercase, and a case-sensitive check drew both teams in the away colour.
    expect(isHomeTeamId('home')).toBe(true)
    expect(isHomeTeamId('away')).toBe(false)
  })

  it('still accepts the capitalised and numeric legacy conventions', () => {
    expect(isHomeTeamId('Home')).toBe(true)
    expect(isHomeTeamId('Home_1')).toBe(true)
    expect(isHomeTeamId('0')).toBe(true)
    expect(isHomeTeamId('Away')).toBe(false)
    expect(isHomeTeamId('1')).toBe(false)
  })

  it('lets away win over a team id that also spells home', () => {
    expect(isHomeTeamId('away_home_united')).toBe(false)
  })

  it('tolerates padding and missing ids', () => {
    expect(isHomeTeamId('  HOME  ')).toBe(true)
    expect(isHomeTeamId('')).toBe(false)
    expect(isHomeTeamId(null)).toBe(false)
    expect(isHomeTeamId(undefined)).toBe(false)
  })
})

describe('isAwayTeamId', () => {
  it('mirrors isHomeTeamId for both conventions', () => {
    expect(isAwayTeamId('away')).toBe(true)
    expect(isAwayTeamId('Away_16')).toBe(true)
    expect(isAwayTeamId('1')).toBe(true)
    expect(isAwayTeamId('home')).toBe(false)
    expect(isAwayTeamId('0')).toBe(false)
  })

  it('leaves an unattributed record on neither side', () => {
    // The point of two predicates rather than `!isHomeTeamId`: an event with no
    // team must not be counted as the away team's.
    for (const unknown of ['', null, undefined, 'Unknown', 'ajax']) {
      expect(isHomeTeamId(unknown)).toBe(false)
      expect(isAwayTeamId(unknown)).toBe(false)
    }
  })
})
