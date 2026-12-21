import type { Annotation, ProviderAnalysisData, TeamSide } from '@/lib/bindings'
import {
  FIFA_CODER_ID,
  fifaRowKind,
  fifaRowTeam,
  fifaTeamSides,
} from '@/features/annotation/utils/fifaRows'

export type TimeRange = [number, number]

/** A phase-only import can lack the player rows used to resolve team codes. */
export function importedPhases(
  annotations: Annotation[],
  projectId: string | undefined,
  analysis: ProviderAnalysisData | null
) {
  const rows = annotations.filter(
    a => a.projectId === projectId && a.coderId === FIFA_CODER_ID
  )
  const phases = rows.filter(a => fifaRowKind(a.label) === 'phase')
  if (!phases.length) return null

  const names = [...new Set(rows.map(a => a.label.trim()))]
  const sides = fifaTeamSides(names, analysis?.players ?? [])
  const codes = new Set(phases.map(a => fifaRowTeam(a.label)))
  const unresolved: string[] = []
  for (const code of codes) {
    if (!code || sides.has(code)) continue
    const team = analysis?.teams.find(
      t =>
        t.teamId === code || t.name?.trim().toLowerCase() === code.toLowerCase()
    )
    const side = (team?.side ?? code).toLowerCase()
    if (side === 'home' || side === 'away') sides.set(code, side)
    else unresolved.push(code)
  }
  return { phases, sides, unresolved }
}

/** FIFA clips overlap, including counter-press and defensive transition. */
function mergedRanges(ranges: TimeRange[]): TimeRange[] {
  const merged: TimeRange[] = []
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1)
    if (last && last[1] >= start) last[1] = Math.max(last[1], end)
    else merged.push([start, end])
  }
  return merged
}

/** Search the disjoint intervals once per event or tracking sample. */
export function inTimeRanges(
  ranges: TimeRange[] | null,
  time: number
): boolean {
  if (!ranges) return true
  let low = 0
  let high = ranges.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    const [start, end] = ranges[mid] as TimeRange
    if (time < start) high = mid - 1
    else if (time > end) low = mid + 1
    else return true
  }
  return false
}

export function analysisRanges(
  annotations: Annotation[],
  imported: ReturnType<typeof importedPhases>,
  assignments: Map<string, TeamSide>,
  categoryFilter: string,
  subcategoryFilter: string,
  labelFilter: string,
  at: (frame: number) => number
) {
  if (categoryFilter === 'all') return null
  const home: TimeRange[] = []
  const away: TimeRange[] = []
  const shared: TimeRange[] = []
  for (const a of imported?.phases ?? annotations) {
    if (a.endFrame === null || a.category !== categoryFilter) continue
    if (subcategoryFilter !== 'all' && a.subcategory !== subcategoryFilter)
      continue
    const range: TimeRange = [at(a.startFrame), at(a.endFrame)]
    if (imported) {
      const code = fifaRowTeam(a.label)
      if (!code) continue
      const side = imported.sides.get(code) ?? assignments.get(code)
      if (side === 'home') home.push(range)
      if (side === 'away') away.push(range)
    } else if (labelFilter === 'all' || a.label === labelFilter) {
      shared.push(range)
    }
  }
  return {
    home: mergedRanges(home),
    away: mergedRanges(away),
    shared: mergedRanges(shared),
  }
}
