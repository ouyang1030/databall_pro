/**
 * Home/away classification for the `teamId` carried on a tracking frame.
 *
 * The value is not one convention but several, depending on where the frames
 * came from:
 *   - provider import (`provider_teams.side`) → lowercase `home` / `away`
 *   - legacy CSV projection → capitalised `Home` / `Away`, or `Home_1`-style ids
 *   - very old imports → numeric `0` (home) / `1` (away)
 *
 * A case-sensitive `teamId.includes('Home')` therefore classified every
 * provider-imported player as away, which drew both teams in the away colour.
 * Matching is case-insensitive, and `away` wins over `home` so an id that
 * happens to contain both (e.g. a club named "Home United" playing away) is not
 * silently flipped. Mirrors `is_home` in `src-tauri/src/db/frames.rs`.
 */
export function isHomeTeamId(teamId: string | null | undefined): boolean {
  if (!teamId) return false
  const normalized = teamId.trim().toLowerCase()
  if (normalized === '1' || normalized.includes('away')) return false
  return normalized === '0' || normalized.includes('home')
}

/**
 * Mirror of {@link isHomeTeamId}. Both are false for an id that names neither
 * side, so callers can tell "away" apart from "no team on this record" instead
 * of treating everything unattributed as away.
 */
export function isAwayTeamId(teamId: string | null | undefined): boolean {
  if (!teamId) return false
  const normalized = teamId.trim().toLowerCase()
  if (normalized === '0' || normalized.includes('home')) return false
  return normalized === '1' || normalized.includes('away')
}
