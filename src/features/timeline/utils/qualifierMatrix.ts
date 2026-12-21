import type { Annotation } from '@/lib/bindings'
import type { TrackGroup } from './groupAnnotations'
import { qualifierKey, type QualifierOrder } from './qualifierOrder'

/** A matrix column: one qualifier. */
export interface MatrixColumn {
  group: string | null
  text: string
}

export interface QualifierMatrixRow {
  key: string
  label: string
  /** The row's annotations, with or without qualifiers. */
  total: number
  /** Per column: the row's annotations carrying its qualifier. */
  counts: number[]
}

export interface QualifierMatrix {
  /** Every group the rows' annotations carry, hidden ones included, in order. */
  groups: (string | null)[]
  /** The qualifiers of the shown groups, in order. */
  columns: MatrixColumn[]
  rows: QualifierMatrixRow[]
  /** Per column: the sum of the rows. */
  totals: number[]
  /** The annotations of all rows. */
  total: number
}

/**
 * The qualifier matrix of the Timeline's rows: a row per row, a column per
 * qualifier the rows' annotations carry — but those of hidden groups — and in
 * each cell the number of the row's annotations carrying its qualifier.
 */
export function buildQualifierMatrix(
  rows: TrackGroup[],
  hiddenGroups: (string | null)[],
  order: QualifierOrder
): QualifierMatrix {
  const textsByGroup = new Map<string | null, Set<string>>()
  for (const row of rows)
    for (const annotation of row.items)
      for (const { group, text } of annotation.qualifiers) {
        const key = group ?? null
        let texts = textsByGroup.get(key)
        if (!texts) {
          texts = new Set()
          textsByGroup.set(key, texts)
        }
        texts.add(text)
      }
  const groups = [...textsByGroup.keys()].sort(order.compareGroups)
  const columns = groups
    .filter(group => !hiddenGroups.includes(group))
    .flatMap(group =>
      [...(textsByGroup.get(group) ?? [])]
        .sort((a, b) => order.compareTexts(group, a, b))
        .map(text => ({ group, text }))
    )
  const columnOf = new Map(
    columns.map((column, index) => [
      qualifierKey(column.group, column.text),
      index,
    ])
  )
  const matrixRows = rows.map(row => {
    const counts = columns.map(() => 0)
    for (const annotation of row.items) {
      const carried = new Set<number>()
      for (const { group, text } of annotation.qualifiers) {
        const index = columnOf.get(qualifierKey(group ?? null, text))
        if (index !== undefined) carried.add(index)
      }
      for (const index of carried) counts[index] = (counts[index] ?? 0) + 1
    }
    return { key: row.key, label: row.label, total: row.items.length, counts }
  })
  return {
    groups,
    columns,
    rows: matrixRows,
    totals: columns.map((_, index) =>
      matrixRows.reduce((sum, row) => sum + (row.counts[index] ?? 0), 0)
    ),
    total: matrixRows.reduce((sum, row) => sum + row.total, 0),
  }
}

/**
 * The annotations a matrix number counts: those of a row, or of all rows
 * (`row` null), carrying a column's qualifier, or all of them (`column` null).
 */
export function matrixAnnotations(
  rows: TrackGroup[],
  row: string | null,
  column: MatrixColumn | null
): Annotation[] {
  return rows
    .filter(candidate => row === null || candidate.key === row)
    .flatMap(candidate => candidate.items)
    .filter(
      annotation =>
        column === null ||
        annotation.qualifiers.some(
          qualifier =>
            (qualifier.group ?? null) === column.group &&
            qualifier.text === column.text
        )
    )
}

/** A column's name: `group: text`, or the text of a qualifier without one. */
export function matrixColumnName(column: MatrixColumn): string {
  return column.group === null ? column.text : `${column.group}: ${column.text}`
}

/**
 * The matrix as tab-separated text for a spreadsheet: a header line, a line
 * per row, then the totals. Every count is a number, zero included.
 */
export function matrixTsv(
  matrix: QualifierMatrix,
  rowLabel: (row: QualifierMatrixRow) => string,
  totalLabel: string
): string {
  const cell = (text: string) => text.replace(/[\t\r\n]+/g, ' ')
  const lines = [
    ['', totalLabel, ...matrix.columns.map(matrixColumnName)],
    ...matrix.rows.map(row => [
      rowLabel(row),
      String(row.total),
      ...row.counts.map(String),
    ]),
    [totalLabel, String(matrix.total), ...matrix.totals.map(String)],
  ]
  return lines.map(line => line.map(cell).join('\t')).join('\n')
}
