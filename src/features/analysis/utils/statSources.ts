import type {
  Annotation,
  FrameIndex,
  ProviderAnalysisData,
} from '@/lib/bindings'
import {
  FIFA_CODER_ID,
  fifaRowKind,
  fifaRowType,
  fifaRowTeam,
  fifaTeamSides,
} from '@/features/annotation/utils/fifaRows'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'
import { providerPlayerLabel, providerTeamLabel } from './providerLabels'

export type SourceKind = 'phase' | 'match' | 'player' | 'event' | 'annotations'

/**
 * How the source list groups the sources: the Timeline's annotations, in the
 * order of its FIFA rows, then the data bundle's data.
 */
export const SOURCE_GROUPS: {
  group: 'annotations' | 'data'
  kinds: SourceKind[]
}[] = [
  { group: 'annotations', kinds: ['annotations', 'phase', 'event', 'player'] },
  { group: 'data', kinds: ['match'] },
]

export interface StatRow {
  /** Original media seconds, including any pre-roll in the recording. */
  start: number
  startFrame?: number
  end: number
  period: number
  periodSeconds: number
  team: string | null
  caption: string
  fields: Record<string, string>
}

export interface StatsSource {
  kind: SourceKind
  rows: StatRow[]
  dimensions: string[]
  teams: Map<string, string>
  defaults: string[]
  transition: string
}

interface StatsInput {
  annotations: Annotation[]
  analysis: ProviderAnalysisData | null
  index: FrameIndex
  syncOffset: number
  driftRate: number
  success: string
  failure: string
}

const defaults: Record<SourceKind, string[]> = {
  phase: ['possession', 'phase'],
  match: ['eventType', 'player', 'outcome'],
  player: ['player', 'action'],
  event: ['eventType'],
  annotations: ['category', 'subcategory', 'label'],
}

function source(kind: SourceKind, rows: StatRow[]): StatsSource {
  rows.sort((a, b) => a.start - b.start)
  const teams = new Map<string, string>()
  const keys = new Set<string>()
  for (const row of rows) {
    if (row.team) teams.set(row.team, row.fields.team ?? row.team)
    for (const key of Object.keys(row.fields))
      if (row.fields[key]) keys.add(key)
  }
  const initial = defaults[kind].filter(k => keys.has(k))
  const dimensions = [...new Set([...initial, ...keys])]
  const transition =
    kind === 'phase' && keys.has('phase')
      ? 'phase'
      : (initial[0] ?? dimensions[0] ?? 'label')
  return {
    kind,
    rows,
    teams,
    dimensions,
    defaults: initial.length ? initial : [transition],
    transition,
  }
}

/** Keep supplier events and timeline codes separate even when they describe the same action. */
export function statSources({
  annotations,
  analysis,
  index,
  syncOffset,
  driftRate,
  success,
  failure,
}: StatsInput): StatsSource[] {
  const groups: Record<SourceKind, StatRow[]> = {
    phase: [],
    match: [],
    player: [],
    event: [],
    annotations: [],
  }
  const starts = analysis?.periodStarts ?? []
  const hasPeriods = starts.some(([id]) => id > 1)
  const matchTime = (time: number, periodId?: number) => {
    const boundary = periodId
      ? starts.find(([id]) => id === periodId)
      : starts.filter(([, start]) => start <= time).at(-1)
    // An unsegmented CSV or video has only a continuous clock.
    if (!hasPeriods) {
      const elapsed = time - (starts[0]?.[1] ?? 0)
      return elapsed < 2700
        ? { period: 1, periodSeconds: elapsed }
        : { period: 2, periodSeconds: elapsed - 2700 }
    }
    return {
      period: periodId ?? boundary?.[0] ?? 1,
      periodSeconds: time - (boundary?.[1] ?? 0),
    }
  }

  const fifaNames = [
    ...new Set(
      annotations
        .filter(a => a.coderId === FIFA_CODER_ID)
        .map(a => a.label.trim())
    ),
  ]
  const sides = fifaTeamSides(fifaNames, analysis?.players ?? [])
  for (const a of annotations) {
    const kind =
      a.coderId === FIFA_CODER_ID ? fifaRowKind(a.label) : 'annotations'
    const team = kind === 'annotations' ? null : fifaRowTeam(a.label)
    const fields: Record<string, string> = {}
    if (team) fields.team = providerTeamLabel(analysis, sides.get(team) ?? team)
    if (kind === 'annotations') {
      if (a.category) fields.category = a.category
      if (a.subcategory) fields.subcategory = a.subcategory
      if (a.coderId) fields.coder = a.coderId
      if (a.label) fields.label = a.label
    } else if (kind === 'phase') {
      fields.possession = a.category
      fields.phase = a.subcategory || fifaRowType(a.label)
    } else if (kind === 'event') {
      fields.eventType = fifaRowType(a.label)
    } else {
      fields.player = fifaRowType(a.label)
      const action = a.qualifiers[0]
      if (action) fields.action = action.group || action.text
    }
    // A group with multiple values is one combination, not multiple clips.
    const values = new Map<string, Set<string>>()
    for (const q of a.qualifiers) {
      const key = 'q:' + (q.group ?? '')
      const set = values.get(key) ?? new Set<string>()
      set.add(q.text)
      values.set(key, set)
    }
    for (const [key, set] of values) fields[key] = [...set].sort().join(' · ')
    const start = presentationTimeOfFrame(index, a.startFrame)
    const end = presentationTimeOfFrame(index, a.endFrame ?? a.startFrame)
    groups[kind].push({
      start,
      end,
      team,
      startFrame: a.startFrame,
      caption: fields.action ? a.label + ' · ' + fields.action : a.label,
      ...matchTime(start * driftRate + syncOffset),
      fields,
    })
  }

  for (const e of analysis?.events ?? []) {
    const team = e.teamId || e.teamSide
    const fields: Record<string, string> = { eventType: e.eventType }
    if (team) fields.team = providerTeamLabel(analysis, team)
    if (e.playerId) fields.player = providerPlayerLabel(analysis, e.playerId)
    if (e.receiverId)
      fields.receiver = providerPlayerLabel(analysis, e.receiverId)
    if (e.subtype) fields.subtype = e.subtype
    if (e.outcome != null) fields.outcome = e.outcome ? success : failure
    const start = (e.timestamp - syncOffset) / driftRate
    groups.match.push({
      start,
      end: start,
      team,
      ...matchTime(e.timestamp, e.periodId),
      fields,
      caption: [fields.team, fields.player, e.eventType]
        .filter(Boolean)
        .join(' · '),
    })
  }
  return (Object.keys(groups) as SourceKind[])
    .filter(kind => groups[kind].length > 0)
    .map(kind => source(kind, groups[kind]))
}

export const scopes = [
  'all',
  'fh',
  'sh',
  '0-15',
  '15-30',
  '30-45',
  '45-60',
  '60-75',
  '75-90',
] as const
export type TimeScope = (typeof scopes)[number]

export function inScope(row: StatRow, scope: TimeScope) {
  if (scope === 'all') return true
  if (scope === 'fh') return row.period === 1
  if (scope === 'sh') return row.period === 2
  const from = Number(scope.split('-')[0])
  const minute = from % 45
  return (
    row.period === (from < 45 ? 1 : 2) &&
    row.periodSeconds >= minute * 60 &&
    (minute === 30 || row.periodSeconds < (minute + 15) * 60)
  )
}
