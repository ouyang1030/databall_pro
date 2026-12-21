import type { Annotation, FifaRowKind, TeamSide } from '@/lib/bindings'
import {
  FIFA_CODER_ID,
  FIFA_PHASES_IN_POSSESSION,
  FIFA_PHASES_OUT_OF_POSSESSION,
  FIFA_TEAM_COLORS,
  fifaRowKind,
  fifaRowTeam,
  fifaRowType,
} from '@/features/annotation/utils/fifaRows'
import type { TimelineFifaFilter } from '@/shared/stores/uiStore'
import {
  groupAnnotations,
  type TimelineGroupingMode,
  type TrackGroup,
} from './groupAnnotations'

/** The team filter value that shows both teams. */
export const ALL_TEAMS = 'all'
/** The kinds of FIFA row, in the order the Timeline offers them. */
export const FIFA_ROW_KINDS: FifaRowKind[] = ['phase', 'event', 'player']

/** A row without a team code (`KICK OFF`) shows for either team. */
export function isFifaRowShown(
  rowName: string,
  kind: FifaRowKind,
  team: string
): boolean {
  if (fifaRowKind(rowName) !== kind) return false
  const rowTeam = fifaRowTeam(rowName)
  return team === ALL_TEAMS || rowTeam === null || rowTeam === team
}

/** Other coders' annotations always show; FIFA ones by kind and team. */
export function isAnnotationShown(
  annotation: Annotation,
  kind: FifaRowKind | null,
  team: string
): boolean {
  return (
    !kind ||
    annotation.coderId !== FIFA_CODER_ID ||
    isFifaRowShown(annotation.label, kind, team)
  )
}

/** FIFA's phases in its order: with the ball, then without it. */
const PHASE_ORDER = [
  ...FIFA_PHASES_IN_POSSESSION,
  ...FIFA_PHASES_OUT_OF_POSSESSION,
]
const KIND_ORDER: FifaRowKind[] = ['phase', 'event', 'player']

interface FifaRow {
  key: string
  label: string
  /** Sorts the rows: kind, then place within the kind, then name. */
  order: [number, number, number]
}

/**
 * A FIFA annotation's row, which holds one type for both teams: a phase, an
 * event type or a player. The name leaves out the team code; a player's row
 * keeps it in its key, so two teams' players never share a row.
 */
function fifaRow(annotation: Annotation, teamCodes: string[]): FifaRow {
  const kind = fifaRowKind(annotation.label)
  const type = fifaRowType(annotation.label)
  const kindRank = KIND_ORDER.indexOf(kind)
  if (kind === 'phase') {
    const phase = annotation.subcategory?.trim() || type
    const rank = PHASE_ORDER.indexOf(phase.toUpperCase())
    return {
      key: phase,
      label: phase,
      order: [kindRank, rank < 0 ? PHASE_ORDER.length : rank, 0],
    }
  }
  if (kind === 'event')
    return { key: type, label: type, order: [kindRank, 0, 0] }
  // Home's players, then away's, then codes the roster does not place.
  const team = teamCodes.indexOf(fifaRowTeam(annotation.label) ?? '')
  return {
    key: annotation.label.trim(),
    label: type,
    order: [
      kindRank,
      team < 0 ? teamCodes.length : team,
      Number.parseInt(type, 10) || 0,
    ],
  }
}

export interface FifaTrackOptions {
  /** How the other coders' rows group. */
  ownMode?: TimelineGroupingMode
  /** The team codes, home first, as the row filter lists them. */
  teams?: FifaRowFilterView['teams']
}

/**
 * The rows of a project holding FIFA annotations: other coders' rows first,
 * grouped by `ownMode`, then FIFA's, one type a row for both teams: phases in
 * FIFA's order, events by name, players by team and shirt number.
 */
export function fifaTrackGroups(
  annotations: Annotation[],
  { ownMode = 'category', teams = [] }: FifaTrackOptions = {}
): TrackGroup[] {
  const own = groupAnnotations(
    annotations.filter(annotation => annotation.coderId !== FIFA_CODER_ID),
    ownMode
  )
  const teamCodes = teams.map(team => team.code)
  const rows = new Map<string, FifaRow & { items: Annotation[] }>()
  for (const annotation of annotations) {
    if (annotation.coderId !== FIFA_CODER_ID) continue
    const row = fifaRow(annotation, teamCodes)
    const entry = rows.get(row.key) ?? { ...row, items: [] }
    entry.items.push(annotation)
    rows.set(row.key, entry)
  }
  const fifa = [...rows.values()]
    .sort(
      (a, b) =>
        a.order[0] - b.order[0] ||
        a.order[1] - b.order[1] ||
        a.order[2] - b.order[2] ||
        a.label.localeCompare(b.label, undefined, { numeric: true }) ||
        a.key.localeCompare(b.key)
    )
    .map(({ key, label, items }) => ({
      key: `${FIFA_CODER_ID}:${key}`,
      label,
      items,
    }))
  return [...own, ...fifa]
}

/**
 * The team of a FIFA clip, as the row filter lists it; null for other clips
 * and for rows without a team code.
 */
export function fifaTeamOf(
  annotation: Annotation,
  view: FifaRowFilterView | null
): FifaRowFilterView['teams'][number] | null {
  if (!view || annotation.coderId !== FIFA_CODER_ID) return null
  const code = fifaRowTeam(annotation.label)
  if (code === null) return null
  return (
    view.teams.find(team => team.code === code) ?? {
      code,
      side: null,
      name: null,
    }
  )
}

/**
 * A FIFA clip's team color while both teams show, by the side the roster
 * gives its team code; null for any other clip.
 */
export function fifaTeamColor(
  annotation: Annotation,
  view: FifaRowFilterView | null
): string | null {
  if (view?.team !== ALL_TEAMS || annotation.coderId !== FIFA_CODER_ID)
    return null
  const code = fifaRowTeam(annotation.label)
  const side = view.teams.find(team => team.code === code)?.side
  return side ? FIFA_TEAM_COLORS[side] : null
}

export interface FifaRowFilterView {
  kind: FifaRowKind
  team: string
  /** How many rows of each kind show under `team`. */
  rows: Record<FifaRowKind, number>
  /** Team codes, home first, with their team's name. */
  teams: { code: string; side: TeamSide | null; name: string | null }[]
}

/**
 * The stored filter while it still fits the rows, else the first kind with
 * rows (phases first) of both teams.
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
