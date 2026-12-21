import type { TFunction } from 'i18next'
import type { MatrixWindowSnapshot } from '@/lib/cross-window-sync'
import type { QualifierChoice } from './qualifierFilter'
import type { MatrixColumn } from './qualifierMatrix'

/**
 * The snapshot the Matrix window keeps: a later one from the same main
 * window, or any from a main window that has reloaded since.
 */
export function newerSnapshot(
  current: MatrixWindowSnapshot | null,
  next: MatrixWindowSnapshot
): MatrixWindowSnapshot {
  if (
    !current ||
    current.authorityId !== next.authorityId ||
    next.sequence > current.sequence
  )
    return next
  return current
}

/** The Timeline's filter in words: `Outcome: Won, Lost · Player: 10`. */
export function filterSummary(
  choices: QualifierChoice[],
  t: TFunction
): string {
  const groups = new Map<string | null, string[]>()
  for (const choice of choices)
    groups.set(choice.group, [
      ...(groups.get(choice.group) ?? []),
      choice.text ?? t('timeline.qualifierFilter.none'),
    ])
  return [...groups]
    .map(
      ([group, texts]) =>
        `${group ?? t('qualifiers.ungrouped')}: ${texts.join(', ')}`
    )
    .join(' · ')
}

export function sameColumn(
  a: MatrixColumn | null,
  b: MatrixColumn | null
): boolean {
  return a === b || (!!a && !!b && a.group === b.group && a.text === b.text)
}
