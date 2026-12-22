import type { Annotation, FifaRowKind, TeamSide } from '@/lib/bindings'
import {
  FIFA_CODER_ID,
  FIFA_PHASES_IN_POSSESSION,
  FIFA_PHASES_OUT_OF_POSSESSION,
  fifaKindOf,
} from '@/features/annotation/utils/fifaRows'
import { TEAM_COLORS } from '@/features/annotation/utils/annotationTeam'
import {
  groupAnnotations,
  type TimelineGroupingMode,
  type TrackGroup,
} from './groupAnnotations'
import { FIFA_ROW_KINDS } from './timelineFilter'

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
 * A project's rows: first the other annotations', grouped by `ownMode` (FIFA's
 * of the first import format among them), then FIFA's, one type a row for both
 * teams: phases in FIFA's order, events by name, players by team and shirt
 * number.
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
  chosen: TeamSide | undefined
): string | null {
  return !chosen && annotation.team ? TEAM_COLORS[annotation.team] : null
}
