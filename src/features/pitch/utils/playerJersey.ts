import type { ProviderAnalysisData } from '@/shared/types'

const MIN_JERSEY_NUMBER = 0
const MAX_JERSEY_NUMBER = 99
const CANONICAL_CSV_PLAYER_ID = /^(Home|Away)_(\d+)$/

export interface PitchJerseyLookup {
  readonly byIdentity: ReadonlyMap<string, string | null>
  readonly allowCanonicalCsvFallback: boolean
}

interface PitchPlayerIdentity {
  playerId: string
  teamId: string
}

function identityKey(teamIdOrSide: string, playerId: string): string {
  return `${teamIdOrSide.trim().toLowerCase()}::${playerId}`
}

function displayJerseyNumber(jersey: number | null): string | null {
  if (
    jersey === null ||
    !Number.isInteger(jersey) ||
    jersey < MIN_JERSEY_NUMBER ||
    jersey > MAX_JERSEY_NUMBER
  ) {
    return null
  }
  return String(jersey)
}

export function buildPitchJerseyLookup(
  analysis: ProviderAnalysisData | null
): PitchJerseyLookup {
  const byIdentity = new Map<string, string | null>()
  for (const player of analysis?.players ?? []) {
    const label = displayJerseyNumber(player.jersey)
    byIdentity.set(identityKey(player.side, player.playerId), label)
    byIdentity.set(identityKey(player.teamId, player.playerId), label)
  }

  return {
    byIdentity,
    // Canonical CSV datasets have no provider roster metadata. If any native
    // team/player metadata exists, do not reinterpret provider actor IDs.
    allowCanonicalCsvFallback:
      !analysis ||
      (analysis.players.length === 0 && analysis.teams.length === 0),
  }
}

export function resolvePitchJerseyLabel(
  lookup: PitchJerseyLookup,
  player: PitchPlayerIdentity
): string | null {
  const key = identityKey(player.teamId, player.playerId)
  if (lookup.byIdentity.has(key)) {
    return lookup.byIdentity.get(key) ?? null
  }
  if (!lookup.allowCanonicalCsvFallback) return null

  const match = CANONICAL_CSV_PLAYER_ID.exec(player.playerId)
  if (!match || match[1]?.toLowerCase() !== player.teamId.toLowerCase()) {
    return null
  }

  const jersey = Number(match[2])
  return displayJerseyNumber(jersey)
}
