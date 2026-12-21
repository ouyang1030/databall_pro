import { describe, expect, it } from 'vitest'
import type { Annotation, CodeButton, CodeWindowLayout } from '@/lib/bindings'
import {
  groupAnnotations,
  hasSubcategories,
  supportsSubcategoryGrouping,
} from './groupAnnotations'

function button(overrides: Partial<CodeButton> = {}): CodeButton {
  return {
    id: crypto.randomUUID(),
    label: '5-4-1',
    color: '#123456',
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    category: 'Defending',
    subcategory: 'Low Block',
    parentId: null,
    shortcut: null,
    zIndex: 0,
    ...overrides,
  }
}

function layout(buttons: CodeButton[]): CodeWindowLayout {
  return { version: '1.0', buttons }
}

function annotation(
  id: string,
  category: string,
  subcategory: string | null
): Annotation {
  return {
    id,
    projectId: 'project-1',
    category,
    subcategory,
    label: '5-4-1',
    startFrame: 405,
    endFrame: 670,
    coderId: 'user',
    schemeVersion: 'codewindow-1.0',
    notes: null,
    qualifiers: [],
    team: null,
    clipPath: null,
    createdAt: '',
    updatedAt: '',
  }
}

describe('Timeline grouping hierarchy', () => {
  it('requires a real Tag with valid category and subcategory values', () => {
    expect(supportsSubcategoryGrouping(null)).toBe(false)
    expect(
      supportsSubcategoryGrouping(layout([button({ subcategory: null })]))
    ).toBe(false)
    expect(
      supportsSubcategoryGrouping(layout([button({ subcategory: '   ' })]))
    ).toBe(false)
    expect(
      supportsSubcategoryGrouping(layout([button({ category: '   ' })]))
    ).toBe(false)
    expect(supportsSubcategoryGrouping(layout([button()]))).toBe(true)
  })

  it('ignores text headings but accepts legacy Tags without buttonType', () => {
    expect(
      supportsSubcategoryGrouping(layout([button({ buttonType: 'text' })]))
    ).toBe(false)
    expect(
      supportsSubcategoryGrouping(
        layout([
          button({ buttonType: 'text' }),
          button({ id: 'legacy-tag', buttonType: undefined }),
        ])
      )
    ).toBe(true)
  })

  it('finds annotations filed by subcategory, whatever the layout', () => {
    expect(hasSubcategories([])).toBe(false)
    expect(
      hasSubcategories([
        annotation('flat', 'Attacking', null),
        annotation('blank', 'Attacking', '  '),
      ])
    ).toBe(false)
    expect(
      hasSubcategories([
        annotation('flat', 'Attacking', null),
        annotation('filed', 'Attacking', 'Build up'),
      ])
    ).toBe(true)
  })

  it('ignores qualifier buttons, which never record', () => {
    expect(
      supportsSubcategoryGrouping(layout([button({ buttonType: 'qualifier' })]))
    ).toBe(false)
  })

  it('groups the same annotations by either presentation dimension', () => {
    const annotations = [
      annotation('a1', 'Attacking', 'Build up'),
      annotation('a2', 'Attacking', 'Creation'),
      annotation('a3', 'Defending', 'Low Block'),
    ]

    const categoryGroups = groupAnnotations(annotations, 'category')
    expect(categoryGroups.map(group => group.label)).toEqual([
      'Attacking',
      'Defending',
    ])
    expect(categoryGroups[0]?.items).toEqual([annotations[0], annotations[1]])

    const subcategoryGroups = groupAnnotations(annotations, 'subcategory')
    expect(subcategoryGroups.map(group => group.label)).toEqual([
      'Build up',
      'Creation',
      'Low Block',
    ])
    expect(annotations[0]).toEqual(annotation('a1', 'Attacking', 'Build up'))
  })

  it('keeps a malformed mixed annotation visible without a synthetic row', () => {
    const withoutSubcategory = annotation('a1', 'Attacking', null)
    const groups = groupAnnotations([withoutSubcategory], 'subcategory')

    expect(groups).toEqual([
      {
        key: 'Attacking',
        label: 'Attacking',
        items: [withoutSubcategory],
      },
    ])
  })
})

describe('Timeline track order', () => {
  it('orders numbers within names by value', () => {
    const groups = groupAnnotations([
      annotation('ten', 'AAA_10 Ana', null),
      annotation('two', 'AAA_2 Bea', null),
      annotation('build', 'AAA_BUILD UP', null),
    ])
    expect(groups.map(group => group.label)).toEqual([
      'AAA_2 Bea',
      'AAA_10 Ana',
      'AAA_BUILD UP',
    ])
  })
})

describe('Timeline rows by subcategory for some annotations', () => {
  it('groups the picked annotations by subcategory in category mode', () => {
    const groups = groupAnnotations(
      [
        annotation('phase', 'In Possession', 'BUILD UP'),
        annotation('own', 'Attacking', 'Build up'),
      ],
      'category',
      a => a.id === 'phase'
    )
    expect(groups.map(group => group.label)).toEqual(['Attacking', 'BUILD UP'])
  })
})
