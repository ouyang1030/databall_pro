import type { Annotation, FifaRowKind, TeamSide } from '@/lib/bindings'
import {
  FIFA_CODER_ID,
  fifaRowKind,
  fifaRowTeam,
} from '@/features/annotation/utils/fifaRows'
import type { TimelineFifaFilter } from '@/shared/stores/uiStore'

/** The team filter value that shows both teams. */
export const ALL_TEAMS = 'all'
/** The kinds of FIFA row, in the order the Timeline offers them. */
export const FIFA_ROW_KINDS: FifaRowKind[] = ['phase', 'event', 'player']

/**
 * Whether a FIFA row shows under a kind and a team. A row without a team code,
 * such as `KICK OFF`, belongs to the match and shows for either team.
 */
export function isFifaRowShown(
  rowName: string,
  kind: FifaRowKind,
  team: string
): boolean {
  if (fifaRowKind(rowName) !== kind) return false
  const rowTeam = fifaRowTeam(rowName)
  return team === ALL_TEAMS || rowTeam === null || rowTeam === team
}

/**
 * Whether the Timeline shows an annotation: every other coder's, and a FIFA
 * one of the chosen kind and team; with no kind chosen, all.
 */
export function isAnnotationShown(
  annotation: Annotation,
  kind: FifaRowKind | null,
  team: string
): boolean {
  return (
    !kind ||
    annotation.coderId !== FIFA_CODER_ID ||
    isFifaRowShown(annotation.category, kind, team)
  )
}

export interface FifaRowFilterView {
  kind: FifaRowKind
  team: string
  /** How many rows of each kind show under `team`. */
  rows: Record<FifaRowKind, number>
  /**
   * The rows' team codes: home first, then away, then codes of no known side,
   * with the name of the team on that side.
   */
  teams: { code: string; side: TeamSide | null; name: string | null }[]
}

/**
 * The FIFA row filter to apply to `rowNames`: the stored one while it fits
 * them — a team code they hold, a kind with rows — and otherwise phases, or
 * the first kind with rows, of both teams.
 */
export function resolveFifaRowFilter(
  rowNames: string[],
  sides: Map<string, TeamSide>,
  teamNames: Partial<Record<TeamSide, string>>,
  stored: TimelineFifaFilter | undefined
): FifaRowFilterView {
  const names = [...new Set(rowNames.map(name => name.trim()))]
  const rank = (code: string) => {
    const side = sides.get(code)
    return side === 'home' ? 0 : side === 'away' ? 1 : 2
  }
  const codes = [
    ...new Set(
      names.map(fifaRowTeam).filter((code): code is string => code !== null)
    ),
  ].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
  const team =
    stored && (stored.team === ALL_TEAMS || codes.includes(stored.team))
      ? stored.team
      : ALL_TEAMS
  const rows = {} as Record<FifaRowKind, number>
  for (const kind of FIFA_ROW_KINDS)
    rows[kind] = names.filter(name => isFifaRowShown(name, kind, team)).length
  const kind =
    stored && rows[stored.kind] > 0
      ? stored.kind
      : (FIFA_ROW_KINDS.find(candidate => rows[candidate] > 0) ?? 'phase')
  return {
    kind,
    team,
    rows,
    teams: codes.map(code => {
      const side = sides.get(code) ?? null
      return { code, side, name: (side && teamNames[side]) || null }
    }),
  }
}
