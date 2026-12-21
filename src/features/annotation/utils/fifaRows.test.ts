import { describe, expect, it } from 'vitest'
import { fifaKindOf, isLegacyFifa } from './fifaRows'

const row = (coderId: string, schemeVersion: string) => ({
  coderId,
  schemeVersion,
})

describe('fifaKindOf', () => {
  it('reads the kind from the scheme version the import writes', () => {
    expect(fifaKindOf(row('FIFA', 'FIFA-phase-v2'))).toBe('phase')
    expect(fifaKindOf(row('FIFA', 'FIFA-event-v2'))).toBe('event')
    expect(fifaKindOf(row('FIFA', 'FIFA-player-v2'))).toBe('player')
  })

  it('gives no kind to the first import format or to other coders', () => {
    expect(fifaKindOf(row('FIFA', 'FIFA-timeline-v1'))).toBeNull()
    expect(fifaKindOf(row('user', 'FIFA-phase-v2'))).toBeNull()
    expect(isLegacyFifa(row('FIFA', 'FIFA-timeline-v1'))).toBe(true)
    expect(isLegacyFifa(row('FIFA', 'FIFA-phase-v2'))).toBe(false)
    expect(isLegacyFifa(row('user', 'v1'))).toBe(false)
  })
})
