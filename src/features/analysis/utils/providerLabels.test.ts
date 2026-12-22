import i18n from '@/i18n/config'
import { describe, expect, it } from 'vitest'
import type { ProviderAnalysisData } from '@/shared/types'
import {
  formatProviderKind,
  providerPlayerLabel,
  providerTeamLabel,
  providerWarningLabel,
} from './providerLabels'
import { mockAnalysis } from '@/test/mocks'

const analysis: ProviderAnalysisData = {
  ...mockAnalysis,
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
  periodStarts: [],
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

  it('replaces home_10 / away_7 with TeamName_10 when team names are set', () => {
    const csvAnalysis: ProviderAnalysisData = {
      ...mockAnalysis,
      teams: [
        { teamId: 'Home', side: 'home', name: 'Ajax' },
        { teamId: 'Away', side: 'away', name: 'PSV' },
      ],
      players: [],
      periodStarts: [],
      events: [],
    }

    expect(providerPlayerLabel(csvAnalysis, 'home_10')).toBe('Ajax_10')
    expect(providerPlayerLabel(csvAnalysis, 'Home_10')).toBe('Ajax_10')
    expect(providerPlayerLabel(csvAnalysis, 'away_7')).toBe('PSV_7')
    expect(providerPlayerLabel(csvAnalysis, 'Away_7')).toBe('PSV_7')
  })

  it('keeps original home_10 if user did not input team names', () => {
    const noTeamAnalysis: ProviderAnalysisData = {
      ...mockAnalysis,
      teams: [
        { teamId: 'Home', side: 'home', name: '' },
        { teamId: 'Away', side: 'away', name: '' },
      ],
      players: [],
      periodStarts: [],
      events: [],
    }

    expect(providerPlayerLabel(noTeamAnalysis, 'home_10')).toBe('home_10')
    expect(providerPlayerLabel(noTeamAnalysis, 'Home_10')).toBe('Home_10')
  })

  it('formats provider kind labels by stripping redundant Hz suffixes', () => {
    expect(formatProviderKind('opta_match_tgv_10')).toBe('opta_match_tgv')
    expect(formatProviderKind('opta_match_tgv10')).toBe('opta_match_tgv')
    expect(formatProviderKind('opta_match_tgv_25')).toBe('opta_match_tgv')
    expect(formatProviderKind('opta_match_tgv25')).toBe('opta_match_tgv')
    expect(formatProviderKind('opta_f24_tracab_25')).toBe('opta_f24_tracab')
    expect(formatProviderKind('fifa')).toBe('FIFA')
    expect(formatProviderKind('canonical_csv', 'databallpy')).toBe(
      'databallpy csv'
    )
    expect(formatProviderKind('fifa', 'databallpy')).toBe('FIFA')
    expect(formatProviderKind('opta_f24_tracab_25', 'databallpy')).toBe(
      'opta_f24_tracab'
    )
  })
})

describe('QC warning localization', () => {
  it('translates a structured warning directly', () => {
    expect(
      providerWarningLabel(
        { code: 'ballMissing', params: { value: '2.50' } },
        i18n.getFixedT('zh')
      )
    ).toBe('活球帧中有 2.50% 缺少球位置（阈值：1%）。')
  })
})
