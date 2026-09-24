import { describe, it, expect } from 'vitest'
import { gkIdForSide, isGoalkeeper } from './goalkeeper'

describe('isGoalkeeper', () => {
  it('matches the configured id for the side', () => {
    expect(isGoalkeeper('p7', 'home', 'p7')).toBe(true)
    expect(isGoalkeeper('p8', 'home', 'p7')).toBe(false)
  })

  it('still finds the keeper when the dataset names no gk id', () => {
    // The regression: a roster-less import resolves gkId to null, and the
    // stricter `playerId === gkId` test then counted the keeper as outfield —
    // formation solved for eleven and printed shapes like `1-4-3-3`.
    expect(isGoalkeeper('home_gk', 'home', null)).toBe(true)
    expect(isGoalkeeper('Away_GK', 'away', null)).toBe(true)
    expect(isGoalkeeper('Home_1', 'home', null)).toBe(true)
    expect(isGoalkeeper('away_01', 'away', null)).toBe(true)
  })

  it('does not credit the other side conventional id', () => {
    expect(isGoalkeeper('away_1', 'home', null)).toBe(false)
    expect(isGoalkeeper('home_1', 'away', null)).toBe(false)
  })

  it('is false for a player the dataset never attributed to a side', () => {
    expect(isGoalkeeper('home_1', null, null)).toBe(false)
    expect(isGoalkeeper('anything_gk', null, 'anything_gk')).toBe(false)
  })

  it('leaves outfield players alone', () => {
    expect(isGoalkeeper('home_9', 'home', null)).toBe(false)
    expect(isGoalkeeper('p23', 'away', 'p1')).toBe(false)
  })
})

describe('gkIdForSide', () => {
  it('picks the id belonging to the side', () => {
    expect(gkIdForSide('home', 'h1', 'a1')).toBe('h1')
    expect(gkIdForSide('away', 'h1', 'a1')).toBe('a1')
    expect(gkIdForSide('home', null, 'a1')).toBeNull()
  })
})
