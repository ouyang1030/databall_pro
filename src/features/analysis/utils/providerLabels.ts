import type { TFunction } from 'i18next'
import type { ProviderQualityWarning } from '@/lib/bindings'
import type { ProviderAnalysisData } from '@/shared/types'

export function providerTeamLabel(
  analysis: ProviderAnalysisData | null,
  teamIdOrSide: string
): string {
  if (!analysis) return teamIdOrSide
  const normalized = teamIdOrSide.toLowerCase()
  const team = analysis.teams.find(
    candidate =>
      candidate.teamId === teamIdOrSide ||
      candidate.side.toLowerCase() === normalized
  )
  return team?.name?.trim() || teamIdOrSide
}

export function providerPlayerLabel(
  analysis: ProviderAnalysisData | null,
  playerId: string
): string {
  if (!analysis) return playerId
  const player = analysis.players.find(
    candidate => candidate.playerId === playerId
  )
  if (player?.name?.trim()) {
    return player.name.trim()
  }

  const homeTeam = analysis.teams.find(
    t => t.side.toLowerCase() === 'home' || t.teamId.toLowerCase() === 'home'
  )
  const awayTeam = analysis.teams.find(
    t => t.side.toLowerCase() === 'away' || t.teamId.toLowerCase() === 'away'
  )

  if (homeTeam?.name?.trim()) {
    const homeName = homeTeam.name.trim()
    if (playerId.startsWith('Home_')) {
      return playerId.replace(/^Home_/, `${homeName}_`)
    }
    if (playerId.startsWith('home_')) {
      return playerId.replace(/^home_/, `${homeName}_`)
    }
  }

  if (awayTeam?.name?.trim()) {
    const awayName = awayTeam.name.trim()
    if (playerId.startsWith('Away_')) {
      return playerId.replace(/^Away_/, `${awayName}_`)
    }
    if (playerId.startsWith('away_')) {
      return playerId.replace(/^away_/, `${awayName}_`)
    }
  }

  return playerId
}

export function formatProviderKind(
  kind: string,
  csvSourceHint?: string | null
): string {
  // The hint describes a CSV only: a native bundle with databallpy-type
  // events is still its own format.
  if (kind === 'canonical_csv' && csvSourceHint === 'databallpy') {
    return 'databallpy csv'
  }
  const normalized = kind.toLowerCase()
  if (normalized.startsWith('opta_match_tgv')) {
    return 'opta_match_tgv'
  }
  if (normalized.startsWith('opta_f24_tracab')) {
    return 'opta_f24_tracab'
  }
  // The stored kind stays `fifa`; the federation is written in capitals.
  if (normalized === 'fifa') {
    return 'FIFA'
  }
  return kind
}

export function providerWarningLabel(
  warning: ProviderQualityWarning,
  t: TFunction
): string {
  return t(`analysis.dataQuality.warning.${warning.code}`, warning.params)
}
