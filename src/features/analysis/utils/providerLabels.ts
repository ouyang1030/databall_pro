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
  return player?.name?.trim() || playerId
}
