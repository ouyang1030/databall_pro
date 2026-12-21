import type { MatrixWindowSnapshot } from '@/lib/cross-window-sync'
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

export function sameColumn(
  a: MatrixColumn | null,
  b: MatrixColumn | null
): boolean {
  return a === b || (!!a && !!b && a.group === b.group && a.text === b.text)
}
