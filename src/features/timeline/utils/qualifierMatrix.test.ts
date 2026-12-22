import { describe, expect, it } from 'vitest'
import type { Annotation, Qualifier } from '@/lib/bindings'
import type { TrackGroup } from './groupAnnotations'
import {
  buildQualifierMatrix,
  matrixAnnotations,
  matrixTsv,
} from './qualifierMatrix'
import { qualifierOrder } from './qualifierOrder'

function annotation(id: string, qualifiers: Qualifier[]): Annotation {
  return {
    id,
    projectId: 'project-1',
    category: 'Attacking',
    subcategory: null,
    label: id,
    startFrame: 0,
    endFrame: 10,
    coderId: 'user',
    schemeVersion: 'codewindow-1.0',
    notes: null,
    qualifiers,
    team: null,
    clipPath: null,
    createdAt: '',
    updatedAt: '',
  }
}

const won = { group: 'Outcome', text: 'Won' }
const lost = { group: 'Outcome', text: 'Lost' }
const a = annotation('a', [
  won,
  { group: 'Player', text: '10' },
  { group: 'Player', text: '7' },
])
const b = annotation('b', [lost])
const c = annotation('c', [])
const d = annotation('d', [won, { group: null, text: 'Review' }])
const rows: TrackGroup[] = [
  { key: 'Build up', label: 'Build up', items: [a, b, c] },
  { key: 'Press', label: 'Press', items: [d] },
]
const plain = qualifierOrder(null)

describe('qualifier matrix', () => {
  it('counts the annotations of a row carrying each qualifier', () => {
    const matrix = buildQualifierMatrix(rows, [], plain)
    expect(matrix.columns).toEqual([
      { group: 'Outcome', text: 'Lost' },
      { group: 'Outcome', text: 'Won' },
      { group: 'Player', text: '7' },
      { group: 'Player', text: '10' },
      { group: null, text: 'Review' },
    ])
    expect(matrix.sections).toHaveLength(1)
    expect(matrix.sections[0]?.rows).toEqual([
      { key: 'Build up', label: 'Build up', total: 3, counts: [1, 1, 1, 1, 0] },
      { key: 'Press', label: 'Press', total: 1, counts: [0, 1, 0, 0, 1] },
    ])
    // Two Player qualifiers on one annotation count once in each column.
    expect(matrix.sections[0]?.totals).toEqual([1, 2, 1, 1, 1])
    expect(matrix.sections[0]?.total).toBe(4)
    expect(matrix.groups).toEqual(['Outcome', 'Player', null])
  })

  it('counts an annotation once per column, even with a repeated qualifier', () => {
    const twice = annotation('twice', [won, won])
    const matrix = buildQualifierMatrix(
      [{ key: 'Row', label: 'Row', items: [twice] }],
      [],
      plain
    )
    expect(matrix.sections[0]?.rows[0]?.counts).toEqual([1])
  })

  it('leaves out the columns of hidden groups but keeps the row totals', () => {
    const matrix = buildQualifierMatrix(rows, ['Player', null], plain)
    expect(matrix.columns).toEqual([lost, won])
    expect(matrix.sections[0]?.rows.map(row => row.total)).toEqual([3, 1])
    expect(matrix.groups).toEqual(['Outcome', 'Player', null])
  })

  it('picks the annotations behind a number', () => {
    const ids = (list: Annotation[]) => list.map(x => x.id)
    expect(ids(matrixAnnotations(rows, 'Build up', won))).toEqual(['a'])
    expect(ids(matrixAnnotations(rows, 'Build up', null))).toEqual([
      'a',
      'b',
      'c',
    ])
    expect(ids(matrixAnnotations(rows, null, won))).toEqual(['a', 'd'])
    expect(ids(matrixAnnotations(rows, null, null))).toEqual([
      'a',
      'b',
      'c',
      'd',
    ])
    expect(
      ids(matrixAnnotations(rows, null, { group: null, text: 'Review' }))
    ).toEqual(['d'])
  })

  it('copies as tab-separated text with every count written', () => {
    const matrix = buildQualifierMatrix(rows, ['Player', null], plain)
    expect(matrixTsv(matrix, row => row.label, 'Total', String)).toBe(
      [
        '\tTotal\tOutcome: Lost\tOutcome: Won',
        'Build up\t3\t1\t1',
        'Press\t1\t0\t1',
        'Total\t4\t1\t2',
      ].join('\n')
    )
  })

  it('adds up each source on its own', () => {
    const fifa: Annotation = {
      ...annotation('f', [won]),
      coderId: 'FIFA',
      schemeVersion: 'FIFA-phase-v2',
    }
    const both: TrackGroup[] = [
      ...rows,
      { key: 'FIFA:phase:PRESS', label: 'PRESS', items: [fifa] },
    ]
    const matrix = buildQualifierMatrix(both, ['Player', null], plain)
    expect(matrix.sections.map(s => [s.source, s.total, s.totals])).toEqual([
      [null, 4, [1, 2]],
      ['phase', 1, [0, 1]],
    ])
    const ids = (source: 'phase' | null) =>
      matrixAnnotations(both, { source }, won).map(x => x.id)
    expect(ids(null)).toEqual(['a', 'd'])
    expect(ids('phase')).toEqual(['f'])
    expect(
      matrixTsv(
        matrix,
        row => row.label,
        'Total',
        source => source ?? 'mine'
      )
    ).toBe(
      [
        '\tTotal\tOutcome: Lost\tOutcome: Won',
        'Build up\t3\t1\t1',
        'Press\t1\t0\t1',
        'mine\t4\t1\t2',
        'PRESS\t1\t0\t1',
        'phase\t1\t0\t1',
      ].join('\n')
    )
  })

  it('keeps tabs and line breaks in names from breaking the cells', () => {
    const matrix = buildQualifierMatrix(
      [{ key: 'x', label: 'Line\tone', items: [annotation('e', [])] }],
      [],
      plain
    )
    expect(
      matrixTsv(matrix, row => row.label, 'Total', String).split('\n')[1]
    ).toBe('Line one\t1')
  })
})
