import { describe, expect, it } from 'vitest'
import type { Annotation, CodeButton, Qualifier } from '@/lib/bindings'
import { buildFifaLayout, isFifaLayout } from './fifaLayouts'

const headers = {
  inPossession: 'With ball',
  outOfPossession: 'Without ball',
  events: 'Events',
  home: 'Home',
  away: 'Away',
  ungrouped: 'No group',
}

const fifa = (
  category: string,
  qualifiers: [string | null, string][],
  coderId = 'FIFA'
): Annotation =>
  ({
    id: crypto.randomUUID(),
    projectId: 'p',
    category,
    label: category,
    subcategory: null,
    coderId,
    qualifiers: qualifiers.map(([group, text]): Qualifier => ({ group, text })),
  }) as Annotation

const labelsOf = (buttons: CodeButton[], type: string) =>
  buttons.filter(b => b.buttonType === type).map(b => b.label)

describe('FIFA Code Window templates', () => {
  const annotations = [
    fifa('XA_BUILD UP', [['BUILD UP', 'Opposed']]),
    fifa('XB_PRESS', [['PRESS LOCATION', 'High']]),
    fifa('XA_THROW IN', [['THROW IN', 'Long']]),
    fifa('XB_THROW IN', [['THROW IN', 'Short']]),
    fifa('KICK OFF', []),
    // A label, then its attributes: only the label's group is offered.
    fifa('XA_10 Ana', [
      ['PASS', 'Done'],
      ['BODY PART', 'Left foot'],
    ]),
    fifa('XB_7 Eve', [['RECEPTION', 'Yes']]),
    // Another coder's annotation is no part of FIFA's scheme.
    fifa('XA_OWN', [['MINE', 'x']], 'user'),
  ]

  it('offers the ten phases, not split by team, with their qualifiers', () => {
    const layout = buildFifaLayout('phase', annotations, headers)
    expect(isFifaLayout(layout)).toBe(true)
    expect(labelsOf(layout.buttons, 'tag')).toEqual([
      'BUILD UP',
      'PROGRESSION',
      'FINAL THIRD',
      'COUNTER ATTACK',
      'ATTACKING TRANSITION',
      'PRESS',
      'BLOCK',
      'COUNTER PRESS',
      'DEFENSIVE TRANSITION',
      'RECOVERY',
    ])
    const tag = layout.buttons.find(b => b.label === 'PRESS')
    expect([tag?.category, tag?.subcategory]).toEqual(['PRESS', null])
    expect(
      layout.buttons
        .filter(b => b.buttonType === 'qualifier')
        .map(b => [b.qualifierGroup, b.label])
    ).toEqual([
      ['BUILD UP', 'Opposed'],
      ['PRESS LOCATION', 'High'],
    ])
    expect(labelsOf(layout.buttons, 'text')).toEqual([
      'With ball',
      'Without ball',
      'BUILD UP',
      'PRESS LOCATION',
    ])
  })

  it('offers each event type once, whatever team the rows were of', () => {
    const layout = buildFifaLayout('event', annotations, headers)
    expect(labelsOf(layout.buttons, 'tag')).toEqual(['KICK OFF', 'THROW IN'])
    expect(labelsOf(layout.buttons, 'qualifier')).toEqual(['Long', 'Short'])
  })

  it('offers twelve players a team and the qualifiers of their labels', () => {
    const layout = buildFifaLayout('player', annotations, headers)
    const players = labelsOf(layout.buttons, 'tag')
    expect(players).toHaveLength(24)
    expect(players.slice(0, 3)).toEqual(['home1', 'home2', 'home3'])
    expect(players.slice(-2)).toEqual(['away11', 'away12'])
    expect(
      layout.buttons
        .filter(b => b.buttonType === 'qualifier')
        .map(b => [b.qualifierGroup, b.label])
    ).toEqual([
      ['PASS', 'Done'],
      ['RECEPTION', 'Yes'],
    ])
  })

  it('keeps every button on the canvas and apart from the others', () => {
    // Many groups, as FIFA's player labels have: two columns of groups.
    const many = Array.from({ length: 20 }, (_, group) =>
      fifa(
        `XA_${group} Player`,
        Array.from(
          { length: (group % 6) + 1 },
          (_, value): [string, string] => [`GROUP ${group}`, `v${value}`]
        )
      )
    )
    for (const kind of ['phase', 'event', 'player'] as const) {
      const { buttons } = buildFifaLayout(kind, many, headers)
      for (const b of buttons) {
        expect(b.x).toBeGreaterThanOrEqual(0)
        expect(b.y).toBeGreaterThanOrEqual(0)
        expect(b.x + b.width).toBeLessThanOrEqual(100)
        expect(b.y + b.height).toBeLessThanOrEqual(100)
        expect(b.width).toBeGreaterThan(0)
        expect(b.height).toBeGreaterThan(0)
      }
      for (const [i, a] of buttons.entries()) {
        for (const b of buttons.slice(i + 1)) {
          const apart =
            a.x + a.width <= b.x + 1e-6 ||
            b.x + b.width <= a.x + 1e-6 ||
            a.y + a.height <= b.y + 1e-6 ||
            b.y + b.height <= a.y + 1e-6
          expect(apart, `${a.label} overlaps ${b.label}`).toBe(true)
        }
      }
      expect(new Set(buttons.map(b => b.id)).size).toBe(buttons.length)
    }
  })

  it('tells a generated template from a layout of the user’s own', () => {
    expect(isFifaLayout({ version: '1.0', buttons: [] })).toBe(false)
    expect(isFifaLayout(null)).toBe(false)
  })
})
