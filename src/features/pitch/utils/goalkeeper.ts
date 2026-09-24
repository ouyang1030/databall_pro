import type { TeamSide } from '@/shared/types/tracking'

/**
 * Player ids datasets conventionally give the goalkeeper, per side, for
 * datasets that carry no explicit GK id. Consulted only after the store's
 * configured GK id and the `_gk` suffix miss.
 */
const GK_ID_FALLBACKS: Record<TeamSide, readonly string[]> = {
  home: ['home_1', 'Home_1', 'home_01', 'Home_01'],
  away: ['away_1', 'Away_1', 'away_01', 'Away_01'],
}

/**
 * Whether `playerId` is the goalkeeper of `side`.
 *
 * The one test every pitch overlay uses. It used to be three: the canvas
 * recognised the `_gk` suffix and the conventional ids, while formation and
 * marking compared against the configured id alone. A project whose tracking
 * data carries no roster — canonical CSV, say — resolves `gkId` to `null`, and
 * the two stricter call sites then counted the keeper as an outfield player:
 * formation solved for eleven and printed shapes like `1-4-3-3`, marking drew
 * a man-marking ring on him.
 *
 * `gkId` is the configured id for that side, or `null` when the dataset never
 * named one.
 */
export function isGoalkeeper(
  playerId: string,
  side: TeamSide | null,
  gkId: string | null
): boolean {
  if (side === null) return false
  if (gkId !== null && playerId === gkId) return true
  if (playerId.toLowerCase().endsWith('_gk')) return true
  return GK_ID_FALLBACKS[side]?.includes(playerId) ?? false
}

/** The configured goalkeeper id for `side`, from a home/away pair. */
export function gkIdForSide(
  side: TeamSide,
  homeGkId: string | null,
  awayGkId: string | null
): string | null {
  return side === 'home' ? homeGkId : awayGkId
}
