export interface Sort<K extends string> {
  key: K
  isAscending: boolean
}

/** Rows by a text or a number, those without one last either way. */
export function sortRows<R, K extends string>(
  rows: R[],
  { key, isAscending }: Sort<K>,
  valueOf: (row: R, key: K) => string | number | null,
  language?: string
): R[] {
  return [...rows].sort((a, b) => {
    const [x, y] = [valueOf(a, key), valueOf(b, key)]
    if (x === null || y === null) return Number(x === null) - Number(y === null)
    const order =
      typeof x === 'string' && typeof y === 'string'
        ? x.localeCompare(y, language, { numeric: true, sensitivity: 'base' })
        : Number(x) - Number(y)
    return isAscending ? order : -order
  })
}
