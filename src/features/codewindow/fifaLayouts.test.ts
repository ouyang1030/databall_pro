import { describe, expect, it } from 'vitest'
import { mockAnalysis } from '@/test/mocks'
import type {
  Annotation,
  CodeButton,
  FifaRowKind,
  Qualifier,
  TeamSide,
} from '@/lib/bindings'
import {
  FIFA_EVENT_TYPES,
  FIFA_GOALKEEPER_GROUPS,
  FIFA_PLAYER_GROUPS,
  FIFA_QUALIFIERS,
} from './fifaBuiltins'
import {
  buildFifaLayout,
  fifaMatchPlayers,
  isFifaLayout,
  type FifaMatchPlayers,
} from './fifaLayouts'

const headers = {
  events: 'Events',
  team: 'Team',
  home: 'Home',
  away: 'Away',
  ungrouped: 'No group',
}

/**
 * A FIFA annotation as the import files it, as its template button records
 * it: a phase under its possession, an event under its type, a player under
 * the team's name.
 */
const fifa = (
  kind: FifaRowKind,
  team: TeamSide | null,
  category: string,
  subcategory: string | null,
  qualifiers: [string | null, string][],
  coderId = 'FIFA'
): Annotation =>
  ({
    id: crypto.randomUUID(),
    projectId: 'p',
    category,
    subcategory,
    label: kind === 'event' ? category : '',
    team,
    coderId,
    schemeVersion: `FIFA-${kind}-v2`,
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

/** Two players who appeared for the home team and one for the away team. */
const match: FifaMatchPlayers = {
  home: {
    team: 'Home FC',
    players: [
      { jersey: 7, name: 'Ana López' },
      { jersey: 10, name: 'Bea Kim' },
    ],
  },
  away: { team: 'Away FC', players: [{ jersey: 9, name: 'Eve Ruiz' }] },
}

/** A full match: sixteen players a team. */
const fullMatch: FifaMatchPlayers = {
  home: {
    team: 'Home FC',
    players: Array.from({ length: 16 }, (_, n) => ({
      jersey: n + 1,
      name: `Home Player ${n + 1}`,
    })),
  },
  away: {
    team: 'Away FC',
    players: Array.from({ length: 16 }, (_, n) => ({
      jersey: n + 1,
      name: `Away Player ${n + 1}`,
    })),
  },
}

/** FIFA's built-in groups as `group: value`. */
const builtIn = (groups: { group: string | null; values: string[] }[]) =>
  new Set(groups.flatMap(g => g.values.map(value => `${g.group}: ${value}`)))

describe('FIFA Code Window templates', () => {
  const annotations = [
    fifa('phase', 'home', 'In Possession', 'BUILD UP', [
      ['BUILD UP', 'Opposed'],
    ]),
    fifa('phase', 'away', 'Out of Possession', 'PRESS', [
      ['PRESS LOCATION', 'High'],
    ]),
    fifa('phase', 'home', 'Out of Possession', 'PRESS', [
      ['PRESS LOCATION', 'Mid'],
      ['PRESS TRIGGER', 'Back pass'],
    ]),
    fifa('event', 'home', 'THROW IN', null, [['THROW IN', 'Long']]),
    fifa('event', 'away', 'THROW IN', null, [['THROW IN', 'Short']]),
    fifa('event', null, 'KICK OFF', null, []),
    // A label, then its attributes: only the label's group is offered.
    fifa('player', 'home', 'Home FC', '10 Ana', [
      ['PASS', 'Done'],
      ['BODY PART', 'Left foot'],
    ]),
    fifa('player', 'away', 'Away FC', '7 Eve', [['RECEPTION', 'Yes']]),
    // Another coder's annotation is no part of FIFA's scheme.
    fifa('event', 'home', 'OWN', null, [['MINE', 'x']], 'user'),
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
      'Team',
    ])
    // A Home and an Away team button, below the phases.
    const teams = layout.buttons.filter(b => b.buttonType === 'team')
    expect(teams.map(b => [b.label, b.team, b.linkedCodes])).toEqual([
      ['Home', 'home', undefined],
      ['Away', 'away', undefined],
    ])
    const lowest = Math.max(...tags.map(b => b.y + b.height))
    expect(teams.every(b => b.y > lowest)).toBe(true)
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
      [...annotations, fifa('event', 'home', 'PENALTY', null, [])],
      headers
    )
    const events = labelsOf(layout.buttons, 'tag')
    expect(events.filter(event => event === 'THROW IN')).toHaveLength(1)
    expect(events).toEqual([
      ...FIFA_EVENT_TYPES.slice(0, FIFA_EVENT_TYPES.indexOf('OFFSIDE') + 1),
      'PENALTY',
      'THROW IN',
    ])
    // Events record no team of their own: the team buttons give one.
    expect(
      layout.buttons.filter(b => b.buttonType === 'tag').some(b => b.team)
    ).toBe(false)
    expect(
      layout.buttons
        .filter(b => b.buttonType === 'team')
        .map(b => [b.label, b.team])
    ).toEqual([
      ['Home', 'home'],
      ['Away', 'away'],
    ])
    expect(labelsOf(layout.buttons, 'qualifier')).toEqual(['Long', 'Short'])
  })

  it('offers FIFA’s event types and qualifiers before any import', () => {
    const layout = buildFifaLayout('event', [], headers)
    expect(labelsOf(layout.buttons, 'tag')).toEqual(FIFA_EVENT_TYPES)
    expect(qualifiersOf(layout.buttons)).toEqual(
      builtIn(Object.values(FIFA_QUALIFIERS.event).flat())
    )
    // Each event type's qualifiers show for it: a group of two event types,
    // as ASSIST - RECEIVED FROM is, has buttons of its own for each.
    const linksOf = (group: string) =>
      layout.buttons
        .filter(b => b.qualifierGroup === group)
        .map(b => b.linkedCodes)
    expect(linksOf('THROW IN - COMPLETION')).toEqual([
      ['THROW IN'],
      ['THROW IN'],
    ])
    expect(linksOf('ASSIST - RECEIVED FROM')).toEqual([
      ['ASSIST'],
      ['ASSIST'],
      ['GOAL'],
      ['GOAL'],
    ])
  })

  it('shares one area among event types, spaced for a full match', () => {
    const layout = buildFifaLayout('event', [], headers, fullMatch)
    const top = (code: string) =>
      Math.min(
        ...layout.buttons
          .filter(b => b.linkedCodes?.includes(code))
          .map(b => b.y)
      )
    expect(top('GOAL')).toBe(top('THROW IN'))
    // Two groups of sixteen players a team still leave room to read a name.
    const scorer = layout.buttons.find(b => b.qualifierGroup === 'GOALSCORER')!
    expect([scorer.width, scorer.height]).toEqual([9.59, 6])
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

  it('files the match’s players under their team, in place of the slots', () => {
    const layout = buildFifaLayout('player', [], headers, match)
    expect(
      layout.buttons
        .filter(b => b.buttonType === 'tag')
        .map(b => [b.category, b.subcategory, b.label, b.team])
    ).toEqual([
      ['Home FC', '7 Ana López', '7 Ana López', 'home'],
      ['Home FC', '10 Bea Kim', '10 Bea Kim', 'home'],
      ['Away FC', '9 Eve Ruiz', '9 Eve Ruiz', 'away'],
    ])
    expect(layout.buttons.some(b => b.buttonType === 'team')).toBe(false)
    expect(labelsOf(layout.buttons, 'text').slice(0, 2)).toEqual([
      'Home FC',
      'Away FC',
    ])
  })

  it('fills the groups naming a player under their event types, home rows first', () => {
    const layout = buildFifaLayout('event', [], headers, match)
    for (const group of FIFA_PLAYER_GROUPS) {
      const buttons = layout.buttons.filter(b => b.qualifierGroup === group)
      const codes = [...new Set(buttons.map(b => b.linkedCodes?.join()))]
      expect(codes).toEqual(
        group === 'ASSIST - PLAYER'
          ? ['ASSIST', 'GOAL']
          : [group === 'GOALSCORER' ? 'GOAL' : 'ATTEMPT AT GOAL']
      )
      const [ana, bea, eve] = buttons as [CodeButton, CodeButton, CodeButton]
      expect([ana, bea, eve].map(b => b.label)).toEqual([
        'Ana López',
        'Bea Kim',
        'Eve Ruiz',
      ])
      expect(bea.y).toBe(ana.y)
      expect(eve.y).toBeGreaterThan(ana.y)
      expect(eve.x).toBe(ana.x)
    }
    // In a FIFA project: the project's groups, and FIFA's spelling of a name
    // it holds, so its annotations light them.
    const fifaProject = buildFifaLayout(
      'event',
      [fifa('event', 'home', 'GOAL', null, [['GOALSCORER', 'ana lopez']])],
      headers,
      match
    )
    const scorers = fifaProject.buttons.filter(
      b => b.qualifierGroup === 'GOALSCORER'
    )
    expect(scorers.map(b => b.label)).toEqual([
      'ana lopez',
      'Bea Kim',
      'Eve Ruiz',
    ])
    // The import files the goal under its type: the type is the only link.
    expect(scorers[0]?.linkedCodes).toEqual(['GOAL'])
    expect(
      fifaProject.buttons.some(b => b.qualifierGroup === 'ASSIST - PLAYER')
    ).toBe(false)
    // Without the match's players, no group naming a player is offered.
    const without = buildFifaLayout('event', [], headers)
    expect(
      without.buttons.some(b =>
        FIFA_PLAYER_GROUPS.includes(b.qualifierGroup ?? '')
      )
    ).toBe(false)
  })

  it('shows the keepers’ groups for the keepers, below the others', () => {
    const keeper = { jersey: 1, name: 'Gil Pan', goalkeeper: true }
    const withKeeper: FifaMatchPlayers = {
      ...match,
      home: { ...match.home, players: [keeper, ...match.home.players] },
    }
    const groupOf = (b: CodeButton) => b.qualifierGroup ?? ''
    const layout = buildFifaLayout('player', [], headers, withKeeper)
    const qualifiers = layout.buttons.filter(b => b.buttonType === 'qualifier')
    const kept = qualifiers.filter(b =>
      FIFA_GOALKEEPER_GROUPS.includes(groupOf(b))
    )
    const always = qualifiers.filter(b => !kept.includes(b))
    expect(kept.length).toBeGreaterThan(0)
    expect(new Set(kept.map(b => b.linkedCodes?.join()))).toEqual(
      new Set(['1 Gil Pan'])
    )
    expect(always.every(b => b.linkedCodes === undefined)).toBe(true)
    expect(Math.min(...kept.map(b => b.y))).toBeGreaterThan(
      Math.max(...always.map(b => b.y + b.height))
    )
    // In a FIFA project, the keeper's annotations have the keeper's label
    // as subcategory, which the link names.
    const fifaProject = buildFifaLayout(
      'player',
      [
        fifa('player', 'home', 'Home FC', '1 Gil Pan', [
          ['GK - INTERVENTION OUTCOME', 'Complete'],
        ]),
        fifa('player', 'home', 'Home FC', '7 Ana López', [
          ['POSSESSION - OUTCOME', 'Possession Won'],
        ]),
      ],
      headers,
      withKeeper
    )
    expect(
      fifaProject.buttons.find(
        b => b.qualifierGroup === 'GK - INTERVENTION OUTCOME'
      )?.linkedCodes
    ).toEqual(['1 Gil Pan'])
    // Without known keepers, their groups always show.
    expect(
      buildFifaLayout('player', [], headers, match).buttons.some(
        b => b.linkedCodes
      )
    ).toBe(false)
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
    // Each slot records its side.
    const teams = layout.buttons
      .filter(b => b.buttonType === 'tag')
      .map(b => b.team)
    expect(teams).toEqual([
      ...Array(12).fill('home'),
      ...Array(12).fill('away'),
    ])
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
        'player',
        'home',
        'Home FC',
        `${group} Player`,
        Array.from(
          { length: (group % 6) + 1 },
          (_, value): [string, string] => [`GROUP ${group}`, `v${value}`]
        )
      )
    )
    // And a phase with groups of many values, which wrap.
    const phases = [
      fifa(
        'phase',
        'home',
        'Out of Possession',
        'PRESS',
        Array.from({ length: 7 }, (_, n): [string, string] => [
          'PRESS LOCATION',
          `p${n}`,
        ])
      ),
      fifa('phase', 'home', 'Out of Possession', 'BLOCK', [
        ['BLOCK LOCATION', 'Low'],
      ]),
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
      // And with the match's players: a full match's thirty-two.
      for (const players of [null, fullMatch]) {
        const { buttons } = buildFifaLayout(kind, [...source], headers, players)
        for (const b of buttons) {
          expect(b.x).toBeGreaterThanOrEqual(0)
          expect(b.y).toBeGreaterThanOrEqual(0)
          expect(b.x + b.width).toBeLessThanOrEqual(100)
          expect(b.y + b.height).toBeLessThanOrEqual(100)
          expect(b.width).toBeGreaterThan(0)
          expect(b.height).toBeGreaterThan(0)
        }
        // Buttons that never show together may share a place.
        const together = (a: CodeButton, b: CodeButton) =>
          !a.linkedCodes ||
          !b.linkedCodes ||
          a.linkedCodes.some(code => b.linkedCodes?.includes(code))
        for (const [i, a] of buttons.entries()) {
          for (const b of buttons.slice(i + 1)) {
            if (!together(a, b)) continue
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
    }
  })

  it('tells a generated template from a layout of the user’s own', () => {
    expect(isFifaLayout({ version: '1.0', buttons: [] })).toBe(false)
    expect(isFifaLayout(null)).toBe(false)
  })
})

describe('The match’s players', () => {
  it('keeps the players with tracking samples, by team and shirt number', () => {
    const player = (
      playerId: string,
      side: string,
      name: string | null,
      jersey: number | null
    ) => ({ playerId, teamId: side, side, name, jersey })
    const analysis = {
      ...mockAnalysis,
      teams: [
        { teamId: 'Home', side: 'Home', name: 'Home FC' },
        { teamId: 'Away', side: 'Away', name: null },
      ],
      players: [
        player('h10', 'Home', 'Bea Kim', 10),
        player('h7', 'Home', ' Ana López ', 7),
        // On the bench all match: no tracking samples.
        player('h20', 'Home', 'Cy Bench', 20),
        player('a9', 'Away', null, null),
      ],
      periodStarts: [],
      events: [],
    }
    const tracked = ['h10', 'h7', 'a9'].map(playerId => ({
      playerId,
      teamId: 'x',
      side: null,
    }))
    expect(
      fifaMatchPlayers(analysis, tracked, {
        homePlayerId: 'h7',
        awayPlayerId: null,
      })
    ).toEqual({
      home: {
        team: 'Home FC',
        players: [
          { jersey: 7, name: 'Ana López', goalkeeper: true },
          { jersey: 10, name: 'Bea Kim', goalkeeper: false },
        ],
      },
      // A team without a name goes by its side, a player by their id.
      away: {
        team: 'Away',
        players: [{ jersey: null, name: 'a9', goalkeeper: false }],
      },
    })
    expect(fifaMatchPlayers(analysis, [])).toBeNull()
    expect(fifaMatchPlayers(null, tracked)).toBeNull()
  })
})
