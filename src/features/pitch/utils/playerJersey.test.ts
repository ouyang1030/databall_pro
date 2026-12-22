import { describe, expect, it } from 'vitest'
import type { ProviderAnalysisData } from '@/shared/types'
import { buildPitchJerseyLookup, resolvePitchJerseyLabel } from './playerJersey'
import { mockAnalysis } from '@/test/mocks'

function analysis(
  players: ProviderAnalysisData['players'],
  teams: ProviderAnalysisData['teams'] = [
    { teamId: 'provider-home', side: 'Home', name: 'Home Team' },
  ]
): ProviderAnalysisData {
  return { ...mockAnalysis, players, teams }
}

describe('Pitch player jersey labels', () => {
  it('resolves canonical CSV Home and Away player numbers', () => {
    const lookup = buildPitchJerseyLookup(null)

    expect(
      resolvePitchJerseyLabel(lookup, {
        playerId: 'Home_7',
        teamId: 'Home',
      })
    ).toBe('7')
    expect(
      resolvePitchJerseyLabel(lookup, {
        playerId: 'Away_16',
        teamId: 'Away',
      })
    ).toBe('16')
  })

  it('rejects mismatched, opaque and out-of-range CSV identities', () => {
    const lookup = buildPitchJerseyLookup(null)

    expect(
      resolvePitchJerseyLabel(lookup, {
        playerId: 'Away_7',
        teamId: 'Home',
      })
    ).toBeNull()
    expect(
      resolvePitchJerseyLabel(lookup, {
        playerId: 'actor-7',
        teamId: 'Home',
      })
    ).toBeNull()
    expect(
      resolvePitchJerseyLabel(lookup, {
        playerId: 'Home_100',
        teamId: 'Home',
      })
    ).toBeNull()
  })

  it('resolves an F24/TRACAB jersey by stable identity and side', () => {
    const lookup = buildPitchJerseyLookup(
      analysis([
        {
          playerId: 'tracab-home-9',
          teamId: 'provider-home',
          side: 'Home',
          name: 'Home Nine',
          jersey: 9,
        },
      ])
    )

    expect(
      resolvePitchJerseyLabel(lookup, {
        playerId: 'tracab-home-9',
        teamId: 'Home',
      })
    ).toBe('9')
  })

  it('resolves Match/TGV goalkeeper and substitute jerseys', () => {
    const lookup = buildPitchJerseyLookup(
      analysis([
        {
          playerId: 'away-gk',
          teamId: 'provider-away',
          side: 'Away',
          name: 'Away Keeper',
          jersey: 1,
        },
        {
          playerId: 'away-sub',
          teamId: 'provider-away',
          side: 'Away',
          name: 'Away Substitute',
          jersey: 22,
        },
      ])
    )

    expect(
      resolvePitchJerseyLabel(lookup, {
        playerId: 'away-gk',
        teamId: 'Away',
      })
    ).toBe('1')
    expect(
      resolvePitchJerseyLabel(lookup, {
        playerId: 'away-sub',
        teamId: 'Away',
      })
    ).toBe('22')
  })

  it('uses provider metadata instead of a CSV-shaped player ID', () => {
    const lookup = buildPitchJerseyLookup(
      analysis([
        {
          playerId: 'Home_7',
          teamId: 'provider-home',
          side: 'Home',
          name: null,
          jersey: 11,
        },
      ])
    )

    expect(
      resolvePitchJerseyLabel(lookup, {
        playerId: 'Home_7',
        teamId: 'Home',
      })
    ).toBe('11')
  })

  it('does not infer a missing native jersey from its actor ID', () => {
    const lookup = buildPitchJerseyLookup(
      analysis([
        {
          playerId: 'Home_7',
          teamId: 'provider-home',
          side: 'Home',
          name: null,
          jersey: null,
        },
      ])
    )

    expect(
      resolvePitchJerseyLabel(lookup, {
        playerId: 'Home_7',
        teamId: 'Home',
      })
    ).toBeNull()
  })

  it('keeps duplicate jersey numbers attached to separate identities', () => {
    const lookup = buildPitchJerseyLookup(
      analysis([
        {
          playerId: 'starter',
          teamId: 'provider-home',
          side: 'Home',
          name: null,
          jersey: 9,
        },
        {
          playerId: 'substitute',
          teamId: 'provider-home',
          side: 'Home',
          name: null,
          jersey: 9,
        },
      ])
    )

    expect(
      resolvePitchJerseyLabel(lookup, {
        playerId: 'starter',
        teamId: 'Home',
      })
    ).toBe('9')
    expect(
      resolvePitchJerseyLabel(lookup, {
        playerId: 'substitute',
        teamId: 'Home',
      })
    ).toBe('9')
  })
})
