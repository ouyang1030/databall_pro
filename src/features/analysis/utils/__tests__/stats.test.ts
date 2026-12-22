import { expect, test, describe } from 'vitest'
import {
  buildSunburstData,
  buildSankeyData,
  signed,
  tenthsLabel,
  transitions,
} from '../stats'
import { statSources } from '../statSources'
import type { Annotation } from '@/lib/bindings'

function rows(annotations: Annotation[], fps = 1) {
  return statSources({
    annotations: annotations.map(a => ({
      ...a,
      qualifiers: a.qualifiers ?? [],
    })),
    analysis: null,
    index: { fps, ptsMs: [], count: 0 },
    syncOffset: 0,
    driftRate: 1,
    success: 'Yes',
    failure: 'No',
    sides: { home: 'Home', away: 'Away' },
  })[0]!.rows
}
function histogram(
  annotations: Annotation[],
  metric: 'frequency' | 'duration'
) {
  return buildSunburstData(
    rows(annotations),
    ['category', 'subcategory', 'label'],
    metric,
    'Uncategorized'
  )
}
function graph(
  annotations: Annotation[],
  gap: number,
  fps: number,
  level: string,
  merge: boolean
) {
  return buildSankeyData(transitions(rows(annotations, fps), level, gap, merge))
}

describe('stats.ts - buildSunburstData', () => {
  const getMockAnnotation = (
    category: string,
    subcategory: string | null,
    label: string,
    startFrame: number,
    endFrame: number | null
  ): Annotation => ({
    id: 'mock',
    projectId: 'p1',
    category,
    subcategory,
    label,
    startFrame,
    endFrame,
    coderId: 'coder1',
    schemeVersion: '1.0',
    notes: null,
    qualifiers: [],
    team: null,
    clipPath: null,
    createdAt: '',
    updatedAt: '',
  })

  test('computes frequency correctly', () => {
    const annotations = [
      getMockAnnotation('Att', 'Pass', 'Short', 0, 100),
      getMockAnnotation('Att', 'Pass', 'Short', 200, 300),
      getMockAnnotation('Att', 'Pass', 'Long', 400, 500),
      getMockAnnotation('Def', null, 'Tackle', 600, 700),
    ]

    const root = histogram(annotations, 'frequency')

    expect(root.children).toHaveLength(2)
    expect(root.value).toBe(4)

    const attNode = root.children!.find(c => c.name === 'Att')!
    expect(attNode.value).toBe(3)

    const passNode = attNode.children!.find(c => c.name === 'Pass')!
    expect(passNode.value).toBe(3)

    const shortLabel = passNode.children!.find(c => c.name === 'Short')!
    expect(shortLabel.value).toBe(2)

    const defNode = root.children!.find(c => c.name === 'Def')!
    expect(defNode.value).toBe(1)
    const miscNode = defNode.children!.find(c => c.name === 'Uncategorized')!
    expect(miscNode.value).toBe(1)
  })

  test('computes duration correctly', () => {
    const annotations = [
      getMockAnnotation('Att', 'Pass', 'Short', 0, 10), // duration: 10
      getMockAnnotation('Att', 'Pass', 'Short', 200, 220), // duration: 20
      getMockAnnotation('Def', null, 'Tackle', 600, null), // point without duration
    ]

    const root = histogram(annotations, 'duration')
    expect(root.value).toBe(10 + 20)

    const attNode = root.children!.find(c => c.name === 'Att')!
    expect(attNode.value).toBe(30)
  })
})

describe('stats.ts - buildSankeyData', () => {
  const getMockAnnotation = (
    category: string,
    subcategory: string | null,
    label: string,
    startFrame: number,
    endFrame: number | null
  ): Annotation => ({
    id: 'mock',
    projectId: 'p1',
    category,
    subcategory,
    label,
    startFrame,
    endFrame,
    coderId: 'coder1',
    schemeVersion: '1.0',
    notes: null,
    qualifiers: [],
    team: null,
    clipPath: null,
    createdAt: '',
    updatedAt: '',
  })

  test('builds bipartite graph correctly', () => {
    const annotations = [
      getMockAnnotation('In Possession', 'Build Up', 'A', 0, 100),
      getMockAnnotation('Defensive Transition', 'Press', 'B', 150, 200),
      getMockAnnotation('In Possession', 'Build Up', 'C', 300, 400),
    ]

    const data = graph(annotations, 5, 50, 'category', false)
    expect(data.nodes.map(n => n.name)).toContain('In Possession (From)')
    expect(data.nodes.map(n => n.name)).toContain('Defensive Transition (To)')

    expect(data.links).toHaveLength(2)

    const link1 = data.links.find(
      l =>
        data.nodes[l.source]?.name === 'In Possession (From)' &&
        data.nodes[l.target]?.name === 'Defensive Transition (To)'
    )
    expect(link1).toBeDefined()
    expect(link1!.value).toBe(1)
  })

  test('respects maxGapSeconds to break chains', () => {
    const annotations = [
      getMockAnnotation('A', null, 'L', 0, 100),
      getMockAnnotation('B', null, 'L', 15000, 15100), // Huge gap
    ]

    const data = graph(annotations, 10, 25, 'category', false)
    expect(data.links).toHaveLength(0)
  })

  test('merges self loops if requested', () => {
    const annotations = [
      getMockAnnotation('A', null, 'L', 0, 100),
      getMockAnnotation('A', null, 'L', 120, 200), // very close to previous A
      getMockAnnotation('B', null, 'L', 300, 400),
    ]

    const dataNoMerge = graph(annotations, 10, 25, 'category', false)
    expect(dataNoMerge.links.reduce((acc, l) => acc + l.value, 0)).toBe(2)

    const dataMerge = graph(annotations, 10, 25, 'category', true)
    expect(dataMerge.links.reduce((acc, l) => acc + l.value, 0)).toBe(1)

    const link1 = dataMerge.links[0]
    expect(link1).toBeDefined()
    expect(dataMerge.nodes[link1!.source]?.name).toBe('A (From)')
    expect(dataMerge.nodes[link1!.target]?.name).toBe('B (To)')
  })
})

describe('Free-text grouping keys', () => {
  const annotation = (
    category: string,
    subcategory: string,
    startFrame: number
  ) =>
    ({
      category,
      subcategory,
      label: 'label',
      startFrame,
      endFrame: startFrame + 1,
    }) as Annotation

  test('keeps categories separate when their paths contain pipes', () => {
    const result = histogram(
      [annotation('A|B', 'C', 0), annotation('A', 'B|C', 10)],
      'frequency'
    )
    expect(
      result.children?.map(category => [
        category.name,
        category.value,
        category.children?.[0]?.name,
        category.children?.[0]?.value,
      ])
    ).toEqual([
      ['A|B', 1, 'C', 1],
      ['A', 1, 'B|C', 1],
    ])
  })

  test('keeps delimiter-like names intact in transitions', () => {
    const result = graph(
      [annotation('A|->|B', '', 0), annotation('C', '', 10)],
      1,
      25,
      'category',
      false
    )
    const link = result.links[0]!
    expect(result.nodes[link.source]?.name).toBe('A|->|B (From)')
    expect(result.nodes[link.target]?.name).toBe('C (To)')
  })
})

test('writes signs and clocks', () => {
  expect(signed(1.25, 1)).toBe('+1.3')
  expect(signed(-4, 0)).toBe('−4')
  // Nothing left after rounding has no sign.
  expect(signed(-0.04, 1)).toBe('0.0')
  expect(tenthsLabel(59.96)).toBe('1:00.0')
  expect(tenthsLabel(-3.25)).toBe('−0:03.3')
  expect(tenthsLabel(-0.01)).toBe('0:00.0')
})
