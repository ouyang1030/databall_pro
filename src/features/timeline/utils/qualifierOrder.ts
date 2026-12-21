import type { CodeWindowLayout } from '@/lib/bindings'
import {
  buttonQualifier,
  isQualifierButton,
} from '@/features/annotation/utils/qualifiers'

/** A qualifier's identity, for maps and React keys. */
export function qualifierKey(group: string | null, text: string): string {
  return JSON.stringify([group, text])
}

export interface QualifierOrder {
  /** Groups by their first qualifier button, then by name; ungrouped last. */
  compareGroups: (a: string | null, b: string | null) => number
  /** A group's texts by their buttons, then by name. */
  compareTexts: (group: string | null, a: string, b: string) => number
}

const byName = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true })

/** `a` and `b` by rank where both have one, a ranked one first, else by name. */
function byRank(
  ranks: Map<string, number>,
  rankKeyA: string,
  rankKeyB: string,
  a: string,
  b: string
): number {
  const ra = ranks.get(rankKeyA)
  const rb = ranks.get(rankKeyB)
  if (ra !== undefined && rb !== undefined) return ra - rb || byName(a, b)
  if (ra !== undefined) return -1
  if (rb !== undefined) return 1
  return byName(a, b)
}

/**
 * The order in which the Timeline's filter and the matrix list qualifiers:
 * where the Code Window's qualifier buttons put them, top to bottom, then left
 * to right — the order the user laid out (`Low`, `Medium`, `High`) — then by
 * name, numbers by value. Qualifiers without a group come last.
 */
export function qualifierOrder(
  layout: CodeWindowLayout | null | undefined
): QualifierOrder {
  const placed = (layout?.buttons ?? [])
    .filter(isQualifierButton)
    .map(button => ({ qualifier: buttonQualifier(button), button }))
    .filter(({ qualifier }) => qualifier.text !== '')
    .sort((a, b) => a.button.y - b.button.y || a.button.x - b.button.x)
  const groupRanks = new Map<string, number>()
  const textRanks = new Map<string, number>()
  placed.forEach(({ qualifier }, index) => {
    if (qualifier.group !== null && !groupRanks.has(qualifier.group))
      groupRanks.set(qualifier.group, index)
    const key = qualifierKey(qualifier.group, qualifier.text)
    if (!textRanks.has(key)) textRanks.set(key, index)
  })
  return {
    compareGroups: (a, b) => {
      if (a === null || b === null)
        return Number(a === null) - Number(b === null)
      return byRank(groupRanks, a, b, a, b)
    },
    compareTexts: (group, a, b) =>
      byRank(textRanks, qualifierKey(group, a), qualifierKey(group, b), a, b),
  }
}
