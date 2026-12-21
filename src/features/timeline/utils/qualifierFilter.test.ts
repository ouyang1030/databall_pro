import { describe, expect, it } from 'vitest'
import type {
  Annotation,
  CodeButton,
  CodeWindowLayout,
  Qualifier,
} from '@/lib/bindings'
import {
  matchesQualifierFilter,
  qualifierOptions,
  toggledChoice,
} from './qualifierFilter'
import { qualifierOrder } from './qualifierOrder'

function annotation(id: string, qualifiers: Qualifier[]): Annotation {
  return {
    id,
    projectId: 'project-1',
    category: 'Attacking',
    subcategory: 'Build up',
    label: 'Build up',
    startFrame: 100,
    endFrame: 200,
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

function qualifierButton(
  label: string,
  qualifierGroup: string | null,
  x: number,
  y: number
): CodeButton {
  return {
    id: `${qualifierGroup}:${label}`,
    label,
    color: '#888888',
    x,
    y,
    width: 10,
    height: 5,
    category: '',
    subcategory: null,
    parentId: null,
    shortcut: null,
    zIndex: 0,
    buttonType: 'qualifier',
    qualifierGroup,
  }
}

function layout(buttons: CodeButton[]): CodeWindowLayout {
  return { version: '1.0', buttons }
}

const won = { group: 'Outcome', text: 'Won' }
const lost = { group: 'Outcome', text: 'Lost' }
const a = annotation('a', [won, { group: 'Player', text: '10' }])
const b = annotation('b', [won, { group: 'Player', text: '7' }])
const c = annotation('c', [lost])
const d = annotation('d', [{ group: null, text: 'Review' }])
const all = [a, b, c, d]
const ids = (choices: Parameters<typeof matchesQualifierFilter>[1]) =>
  all.filter(x => matchesQualifierFilter(x, choices)).map(x => x.id)

describe('qualifier filter', () => {
  it('passes every annotation without choices', () => {
    expect(ids([])).toEqual(['a', 'b', 'c', 'd'])
  })

  it('combines the choices of one group with OR', () => {
    expect(ids([won, lost])).toEqual(['a', 'b', 'c'])
  })

  it('combines groups with AND', () => {
    expect(ids([won, { group: 'Player', text: '10' }])).toEqual(['a'])
    expect(ids([lost, { group: 'Player', text: '10' }])).toEqual([])
  })

  it("passes annotations without the group on the group's none", () => {
    expect(ids([{ group: 'Outcome', text: null }])).toEqual(['d'])
    expect(ids([{ group: 'Player', text: null }, lost])).toEqual(['c'])
    // "None" is one more choice of its group, combined with OR.
    expect(ids([{ group: 'Outcome', text: null }, lost])).toEqual(['c', 'd'])
  })

  it('treats qualifiers without a group as a group of their own', () => {
    expect(ids([{ group: null, text: 'Review' }])).toEqual(['d'])
    expect(ids([{ group: null, text: null }])).toEqual(['a', 'b', 'c'])
  })

  it('compares the stored text exactly', () => {
    expect(ids([{ group: 'Outcome', text: 'won' }])).toEqual([])
  })

  it('adds a choice, and removes it when chosen again', () => {
    expect(toggledChoice([won], lost)).toEqual([won, lost])
    expect(
      toggledChoice([won, lost], { group: 'Outcome', text: 'Won' })
    ).toEqual([lost])
  })
})

describe('qualifier options', () => {
  it('lists the groups and texts of the annotations, ungrouped last', () => {
    expect(qualifierOptions(all, [], qualifierOrder(null))).toEqual([
      { group: 'Outcome', texts: ['Lost', 'Won'] },
      { group: 'Player', texts: ['7', '10'] },
      { group: null, texts: ['Review'] },
    ])
  })

  it('keeps a chosen qualifier no annotation carries', () => {
    expect(
      qualifierOptions(
        [c],
        [
          { group: 'Outcome', text: 'Drawn' },
          { group: 'Pressure', text: null },
        ],
        qualifierOrder(null)
      )
    ).toEqual([
      { group: 'Outcome', texts: ['Drawn', 'Lost'] },
      { group: 'Pressure', texts: [] },
    ])
  })
})

describe('qualifier order', () => {
  const order = qualifierOrder(
    layout([
      qualifierButton('High', 'Pressure', 30, 10),
      qualifierButton('Low', 'Pressure', 10, 10),
      qualifierButton('Medium', 'Pressure', 20, 10),
      qualifierButton('Won', 'Outcome', 10, 40),
      qualifierButton('Lost', 'Outcome', 20, 40),
      { ...qualifierButton('Ignored', 'Zone', 0, 0), buttonType: 'tag' },
    ])
  )

  it('follows the buttons top to bottom, then left to right', () => {
    const groups = ['Outcome', 'Zone', null, 'Pressure']
    expect(groups.sort(order.compareGroups)).toEqual([
      'Pressure',
      'Outcome',
      'Zone',
      null,
    ])
    expect(
      ['High', 'Low', 'Medium'].sort((x, y) =>
        order.compareTexts('Pressure', x, y)
      )
    ).toEqual(['Low', 'Medium', 'High'])
  })

  it('puts texts without a button after those with one, by name', () => {
    expect(
      ['Drawn', 'Lost', 'Abandoned', 'Won'].sort((x, y) =>
        order.compareTexts('Outcome', x, y)
      )
    ).toEqual(['Won', 'Lost', 'Abandoned', 'Drawn'])
  })

  it('orders groups and texts without buttons by name, numbers by value', () => {
    const plain = qualifierOrder(null)
    expect(['B', 'a', 'C'].sort(plain.compareGroups)).toEqual(['a', 'B', 'C'])
    expect(
      ['10', '2', '1'].sort((x, y) => plain.compareTexts('Player', x, y))
    ).toEqual(['1', '2', '10'])
  })
})
