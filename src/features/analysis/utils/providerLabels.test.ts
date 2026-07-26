import { describe, expect, it } from 'vitest'
import type { ProviderAnalysisData } from '@/shared/types'
import { providerPlayerLabel, providerTeamLabel } from './providerLabels'

const analysis: ProviderAnalysisData = {
  teams: [{ teamId: 'opaque-home', side: 'Home', name: 'Ajax' }],
  players: [
    {
      playerId: 'opaque-player',
      teamId: 'opaque-home',
      side: 'Home',
      name: 'Player Name',
      jersey: 9,
    },
  ],
  events: [],
}

describe('provider analysis labels', () => {
  it('resolves a team by provider id or tactical side', () => {
    expect(providerTeamLabel(analysis, 'opaque-home')).toBe('Ajax')
    expect(providerTeamLabel(analysis, 'Home')).toBe('Ajax')
  })

  it('resolves player names and preserves ids as fallback', () => {
    expect(providerPlayerLabel(analysis, 'opaque-player')).toBe('Player Name')
    expect(providerPlayerLabel(analysis, 'missing')).toBe('missing')
  })
})
