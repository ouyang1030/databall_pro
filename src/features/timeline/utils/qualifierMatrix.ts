import type { Annotation, FifaRowKind } from '@/lib/bindings'
import { fifaKindOf } from '@/features/annotation/utils/fifaRows'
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

/** The rows of one source and their sums: two sources never add up. */
export interface MatrixSection {
  /** FIFA's kind, or null for the other annotations. */
  source: FifaRowKind | null
  rows: QualifierMatrixRow[]
  /** Per column: the sum of the rows. */
  totals: number[]
  /** The annotations of the rows. */
  total: number
}

/**
 * The rows a matrix number counts: one by its key, those of one source, or
 * null for all of them, which only a matrix of one source offers.
 */
export type MatrixRowRef = string | { source: FifaRowKind | null } | null

export interface QualifierMatrix {
  /** Every group the rows' annotations carry, hidden ones included, in order. */
  groups: (string | null)[]
  /** The qualifiers of the shown groups, in order. */
  columns: MatrixColumn[]
  /** By source, in the order of the rows. */
  sections: MatrixSection[]
}

/** The source of a row, which never mixes FIFA's annotations with others. */
function sourceOf(row: TrackGroup): FifaRowKind | null {
  return row.items[0] ? fifaKindOf(row.items[0]) : null
}

/**
 * The qualifier matrix of the Timeline's rows: a row per row, a column per
 * qualifier the rows' annotations carry — but those of hidden groups — and in
 * each cell the number of the row's annotations carrying its qualifier. The
 * rows of each source add up on their own.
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
  const sections: MatrixSection[] = []
  for (const row of rows) {
    const source = sourceOf(row)
    let section = sections.find(other => other.source === source)
    if (!section) {
      section = { source, rows: [], totals: columns.map(() => 0), total: 0 }
      sections.push(section)
    }
    const counts = columns.map(() => 0)
    for (const annotation of row.items) {
      const carried = new Set<number>()
      for (const { group, text } of annotation.qualifiers) {
        const index = columnOf.get(qualifierKey(group ?? null, text))
        if (index !== undefined) carried.add(index)
      }
      for (const index of carried) counts[index] = (counts[index] ?? 0) + 1
    }
    const total = row.items.length
    section.rows.push({ key: row.key, label: row.label, total, counts })
    section.totals = section.totals.map((sum, i) => sum + (counts[i] ?? 0))
    section.total += total
  }
  return { groups, columns, sections }
}

/**
 * The annotations a matrix number counts: those of the rows `row` names,
 * carrying a column's qualifier, or all of them (`column` null).
 */
export function matrixAnnotations(
  rows: TrackGroup[],
  row: MatrixRowRef,
  column: MatrixColumn | null
): Annotation[] {
  return rows
    .filter(
      candidate =>
        row === null ||
        (typeof row === 'string'
          ? candidate.key === row
          : sourceOf(candidate) === row.source)
    )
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
 * per row, each source's rows followed by their totals. Every count is a
 * number, zero included.
 */
export function matrixTsv(
  matrix: QualifierMatrix,
  rowLabel: (row: QualifierMatrixRow) => string,
  totalLabel: string,
  sourceLabel: (source: FifaRowKind | null) => string
): string {
  const cell = (text: string) => text.replace(/[\t\r\n]+/g, ' ')
  const lines = [
    ['', totalLabel, ...matrix.columns.map(matrixColumnName)],
    ...matrix.sections.flatMap(section => [
      ...section.rows.map(row => [
        rowLabel(row),
        String(row.total),
        ...row.counts.map(String),
      ]),
      [
        matrix.sections.length > 1 ? sourceLabel(section.source) : totalLabel,
        String(section.total),
        ...section.totals.map(String),
      ],
    ]),
  ]
  return lines.map(line => line.map(cell).join('\t')).join('\n')
}
