import type { Annotation, FifaRowKind, TeamSide } from '@/lib/bindings'
import {
  FIFA_CODER_ID,
  FIFA_PHASES_IN_POSSESSION,
  FIFA_PHASES_OUT_OF_POSSESSION,
  fifaKindOf,
  isLegacyFifa,
} from '@/features/annotation/utils/fifaRows'
import {
  TEAM_COLORS,
  type TeamNames,
} from '@/features/annotation/utils/annotationTeam'
import {
  ALL_TEAMS,
  type TimelineFifaFilter,
  type TimelineTeamChoice,
} from '@/shared/stores/uiStore'
import {
  groupAnnotations,
  type TimelineGroupingMode,
  type TrackGroup,
} from './groupAnnotations'

export { ALL_TEAMS }
/** The kinds of FIFA row, in the order the Timeline offers them. */
export const FIFA_ROW_KINDS: FifaRowKind[] = ['phase', 'event', 'player']

/** An annotation without a team (`KICK OFF`) shows for either team. */
export function isTeamShown(
  annotation: Pick<Annotation, 'team'>,
  team: TimelineTeamChoice
): boolean {
  return (
    team === ALL_TEAMS || annotation.team === null || annotation.team === team
  )
}

/**
 * FIFA's annotations show one kind at a time; every annotation with a team,
 * whoever coded it, by the team choice.
 */
export function isAnnotationShown(
  annotation: Annotation,
  kind: FifaRowKind | null,
  team: TimelineTeamChoice
): boolean {
  const own = fifaKindOf(annotation)
  return (!kind || !own || own === kind) && isTeamShown(annotation, team)
}

/** FIFA's phases in its order: with the ball, then without it. */
const PHASE_ORDER = [
  ...FIFA_PHASES_IN_POSSESSION,
  ...FIFA_PHASES_OUT_OF_POSSESSION,
]
/** Home's players, then away's, then any without a team. */
const TEAM_ORDER: (TeamSide | null)[] = ['home', 'away', null]

interface FifaRow {
  key: string
  label: string
  /** Sorts the rows: kind, then place within the kind; then by label. */
  order: [number, number]
}

/**
 * A FIFA annotation's row, which holds one type for both teams: a phase (its
 * subcategory), an event type (its category) or a player (its subcategory;
 * the team is in the key, so two teams' players never share a row).
 */
function fifaRow(annotation: Annotation, kind: FifaRowKind): FifaRow {
  const kindRank = FIFA_ROW_KINDS.indexOf(kind)
  const name = annotation.subcategory ?? annotation.category
  if (kind === 'phase') {
    const rank = PHASE_ORDER.indexOf(name.toUpperCase())
    return {
      key: `phase:${name}`,
      label: name,
      order: [kindRank, rank < 0 ? PHASE_ORDER.length : rank],
    }
  }
  if (kind === 'event')
    return {
      key: `event:${annotation.category}`,
      label: annotation.category,
      order: [kindRank, 0],
    }
  return {
    key: `player:${annotation.team ?? ''}:${name}`,
    label: name,
    order: [kindRank, TEAM_ORDER.indexOf(annotation.team)],
  }
}

/**
 * The rows of a project holding FIFA annotations: the other annotations'
 * rows first, grouped by `ownMode` (FIFA's of the first import format among
 * them), then FIFA's, one type a row for both teams: phases in FIFA's order,
 * events by name, players by team and shirt number.
 */
export function fifaTrackGroups(
  annotations: Annotation[],
  ownMode: TimelineGroupingMode = 'category'
): TrackGroup[] {
  const own = groupAnnotations(
    annotations.filter(annotation => fifaKindOf(annotation) === null),
    ownMode
  )
  const rows = new Map<string, FifaRow & { items: Annotation[] }>()
  for (const annotation of annotations) {
    const kind = fifaKindOf(annotation)
    if (!kind) continue
    const row = fifaRow(annotation, kind)
    const entry = rows.get(row.key) ?? { ...row, items: [] }
    entry.items.push(annotation)
    rows.set(row.key, entry)
  }
  const fifa = [...rows.values()]
    .sort(
      (a, b) =>
        a.order[0] - b.order[0] ||
        a.order[1] - b.order[1] ||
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

/** A clip's team color while both teams show; null for any other clip. */
export function teamColor(
  annotation: Pick<Annotation, 'team'>,
  teams: TeamFilterView | null
): string | null {
  return teams?.team === ALL_TEAMS && annotation.team
    ? TEAM_COLORS[annotation.team]
    : null
}

export interface FifaRowFilterView {
  kind: FifaRowKind
  /** How many rows of each kind show under the team choice. */
  rows: Record<FifaRowKind, number>
}

export interface TeamFilterView {
  team: TimelineTeamChoice
  /** The dataset's team names, which the choice's options show. */
  names: TeamNames
}

/** What the Timeline filters its rows by. */
export interface TimelineFilterView {
  /** FIFA's rows; null without imported FIFA annotations. */
  fifa: FifaRowFilterView | null
  /** The team choice; null while no annotation has a team. */
  teams: TeamFilterView | null
  /** FIFA annotations of the first import format, shown as plain rows. */
  legacyFifa: boolean
}

/**
 * The stored filter while it still fits the annotations: else both teams,
 * and the first kind with rows, phases first.
 */
export function resolveTimelineFilter(
  annotations: Annotation[],
  names: TeamNames,
  stored: TimelineFifaFilter | undefined
): TimelineFilterView {
  const team =
    stored && annotations.some(annotation => annotation.team === stored.team)
      ? stored.team
      : ALL_TEAMS
  const keys: Record<FifaRowKind, Set<string>> = {
    phase: new Set(),
    event: new Set(),
    player: new Set(),
  }
  for (const annotation of annotations) {
    const kind = fifaKindOf(annotation)
    if (kind && isTeamShown(annotation, team))
      keys[kind].add(fifaRow(annotation, kind).key)
  }
  const rows = {
    phase: keys.phase.size,
    event: keys.event.size,
    player: keys.player.size,
  }
  const kind =
    stored && rows[stored.kind] > 0
      ? stored.kind
      : (FIFA_ROW_KINDS.find(candidate => rows[candidate] > 0) ?? 'phase')
  return {
    fifa: annotations.some(annotation => fifaKindOf(annotation))
      ? { kind, rows }
      : null,
    teams: annotations.some(annotation => annotation.team)
      ? { team, names }
      : null,
    legacyFifa: annotations.some(isLegacyFifa),
  }
}

/** The filter to remember after a change to what the Timeline shows. */
export function changedFilter(
  view: Pick<TimelineFilterView, 'fifa' | 'teams'>,
  change: Partial<TimelineFifaFilter>
): TimelineFifaFilter {
  return {
    kind: view.fifa?.kind ?? 'phase',
    team: view.teams?.team ?? ALL_TEAMS,
    ...change,
  }
}
