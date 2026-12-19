import { describe, expect, it } from 'vitest'
import { fifaRowKind } from './fifaRows'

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
})
