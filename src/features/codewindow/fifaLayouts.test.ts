import { describe, expect, it } from 'vitest'
import type { Annotation, CodeButton, Qualifier } from '@/lib/bindings'
import { FIFA_EVENT_TYPES, FIFA_QUALIFIERS } from './fifaBuiltins'
import { buildFifaLayout, isFifaLayout } from './fifaLayouts'

const headers = {
  events: 'Events',
  home: 'Home',
  away: 'Away',
  ungrouped: 'No group',
}

/** A FIFA annotation: phases are filed under their possession, other rows under their name. */
const fifa = (
  label: string,
  qualifiers: [string | null, string][],
  coderId = 'FIFA',
  category = label
): Annotation =>
  ({
    id: crypto.randomUUID(),
    projectId: 'p',
    category,
    label,
    subcategory: null,
    coderId,
    qualifiers: qualifiers.map(([group, text]): Qualifier => ({ group, text })),
  }) as Annotation

const labelsOf = (buttons: CodeButton[], type: string) =>
  buttons.filter(b => b.buttonType === type).map(b => b.label)

/** A layout's qualifier buttons as `group: value`, in any order. */
const qualifiersOf = (buttons: CodeButton[]) =>
  new Set(
    buttons
      .filter(b => b.buttonType === 'qualifier')
      .map(b => `${b.qualifierGroup}: ${b.label}`)
  )

/** FIFA's built-in groups as `group: value`. */
const builtIn = (groups: { group: string | null; values: string[] }[]) =>
  new Set(groups.flatMap(g => g.values.map(value => `${g.group}: ${value}`)))

describe('FIFA Code Window templates', () => {
  const annotations = [
    fifa('XA_BUILD UP', [['BUILD UP', 'Opposed']], 'FIFA', 'In Possession'),
    fifa('XB_PRESS', [['PRESS LOCATION', 'High']], 'FIFA', 'Out of Possession'),
    fifa(
      'XA_PRESS',
      [
        ['PRESS LOCATION', 'Mid'],
        ['PRESS TRIGGER', 'Back pass'],
      ],
      'FIFA',
      'Out of Possession'
    ),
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

  it('files the ten phases by possession, each beside its qualifiers', () => {
    const layout = buildFifaLayout('phase', annotations, headers)
    expect(isFifaLayout(layout)).toBe(true)
    const tags = layout.buttons.filter(b => b.buttonType === 'tag')
    expect(tags.map(b => [b.category, b.label])).toEqual([
      ['In Possession', 'BUILD UP'],
      ['In Possession', 'PROGRESSION'],
      ['In Possession', 'FINAL THIRD'],
      ['In Possession', 'COUNTER ATTACK'],
      ['In Possession', 'ATTACKING TRANSITION'],
      ['Out of Possession', 'PRESS'],
      ['Out of Possession', 'BLOCK'],
      ['Out of Possession', 'COUNTER PRESS'],
      ['Out of Possession', 'DEFENSIVE TRANSITION'],
      ['Out of Possession', 'RECOVERY'],
    ])
    expect(tags.every(b => b.subcategory === b.label)).toBe(true)
    expect(labelsOf(layout.buttons, 'text')).toEqual([
      'In Possession',
      'BUILD UP',
      'Out of Possession',
      'PRESS LOCATION',
      'PRESS TRIGGER',
    ])
    // A phase's qualifiers sit to its right, within its height.
    const press = tags.find(b => b.label === 'PRESS') as CodeButton
    const pressQualifiers = layout.buttons.filter(
      b =>
        b.buttonType === 'qualifier' && b.qualifierGroup?.startsWith('PRESS ')
    )
    expect(pressQualifiers.map(b => b.label)).toEqual([
      'High',
      'Mid',
      'Back pass',
    ])
    for (const b of pressQualifiers) {
      expect(b.x).toBeGreaterThan(press.x + press.width)
      expect(b.y).toBeGreaterThanOrEqual(press.y)
      expect(b.y + b.height).toBeLessThanOrEqual(press.y + press.height + 1e-6)
    }
    // Out of Possession is the right-hand column.
    const ip = tags.find(b => b.label === 'BUILD UP') as CodeButton
    expect(press.x).toBeGreaterThan(ip.x + ip.width)
  })

  it('offers FIFA’s event types and the rows’ others, once whatever the team', () => {
    const layout = buildFifaLayout(
      'event',
      [...annotations, fifa('XA_PENALTY', [])],
      headers
    )
    const events = labelsOf(layout.buttons, 'tag')
    expect(events.filter(event => event === 'THROW IN')).toHaveLength(1)
    expect(events).toEqual([
      ...FIFA_EVENT_TYPES.slice(0, FIFA_EVENT_TYPES.indexOf('OFFSIDE') + 1),
      'PENALTY',
      'THROW IN',
    ])
    expect(labelsOf(layout.buttons, 'qualifier')).toEqual(['Long', 'Short'])
  })

  it('offers FIFA’s event types and qualifiers before any import', () => {
    const layout = buildFifaLayout('event', [], headers)
    expect(labelsOf(layout.buttons, 'tag')).toEqual(FIFA_EVENT_TYPES)
    expect(qualifiersOf(layout.buttons)).toEqual(builtIn(FIFA_QUALIFIERS.event))
  })

  it('files FIFA’s phase qualifiers beside their phases before any import', () => {
    const layout = buildFifaLayout('phase', [], headers)
    expect(labelsOf(layout.buttons, 'tag')).toHaveLength(10)
    expect(qualifiersOf(layout.buttons)).toEqual(
      builtIn(Object.values(FIFA_QUALIFIERS.phase).flat())
    )
    // A group's header sits level with its phase, as the annotations' do.
    const press = layout.buttons.find(b => b.label === 'PRESS')!
    const location = layout.buttons.find(b => b.label === 'PRESS - LOCATION')!
    expect(location.y).toBe(press.y)
    expect(location.x).toBeGreaterThan(press.x)
  })

  it('offers FIFA’s player label qualifiers before any import', () => {
    const layout = buildFifaLayout('player', [], headers)
    expect(labelsOf(layout.buttons, 'tag')).toHaveLength(24)
    expect(qualifiersOf(layout.buttons)).toEqual(
      builtIn(FIFA_QUALIFIERS.player)
    )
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
    // And a phase with groups of many values, which wrap.
    const phases = [
      fifa(
        'XA_PRESS',
        Array.from({ length: 7 }, (_, n): [string, string] => [
          'PRESS LOCATION',
          `p${n}`,
        ]),
        'FIFA',
        'Out of Possession'
      ),
      fifa(
        'XA_BLOCK',
        [['BLOCK LOCATION', 'Low']],
        'FIFA',
        'Out of Possession'
      ),
    ]
    // FIFA's own qualifiers too, as a project without FIFA annotations has.
    for (const [kind, source] of [
      ['phase', [...many, ...phases]],
      ['event', [...many, ...phases]],
      ['player', [...many, ...phases]],
      ['phase', []],
      ['event', []],
      ['player', []],
    ] as const) {
      const { buttons } = buildFifaLayout(kind, [...source], headers)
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
