import { describe, it, expect } from 'vitest'
import { TACTICAL_PHASES_LAYOUT } from './tacticalPhasesLayout'

describe('TACTICAL_PHASES_LAYOUT', () => {
  const buttons = TACTICAL_PHASES_LAYOUT.buttons
  const findByLabel = (
    label: string,
    category?: string,
    subcategory?: string
  ) =>
    buttons.find(
      b =>
        b.label === label &&
        (!category || b.category === category) &&
        (!subcategory || b.subcategory === subcategory)
    )

  it('declares layout version 1.0', () => {
    expect(TACTICAL_PHASES_LAYOUT.version).toBe('1.0')
  })

  it('has the 122 buttons of the Game4 scheme', () => {
    expect(buttons.length).toBe(122)
  })

  it('contains the four core main phases (1st Level)', () => {
    const attackingCount = buttons.filter(
      b => b.category === 'Attacking'
    ).length
    const defensiveTransCount = buttons.filter(
      b => b.category === 'Defensive Transition'
    ).length
    const defendingCount = buttons.filter(
      b => b.category === 'Defending'
    ).length
    const offensiveTransCount = buttons.filter(
      b => b.category === 'Offensive Transition'
    ).length

    expect(attackingCount).toBe(38) // Build Up 13 + Progression 13 + Creation 12
    expect(defensiveTransCount).toBe(26) // Counterpressing 11 + Delay & Recovery 15
    expect(defendingCount).toBe(32) // Low Block 9 + Mid Block 12 + High Block 11
    expect(offensiveTransCount).toBe(26) // Counterattack 13 + Delayed Attack 13
  })

  it('contains the correct subphases (2nd Level)', () => {
    // Attacking Subphases
    expect(findByLabel('Build Up', 'Attacking', 'Build up')).toBeDefined()
    expect(findByLabel('Progression', 'Attacking', 'Progression')).toBeDefined()
    expect(findByLabel('Creation', 'Attacking', 'Creation')).toBeDefined()

    // Defensive Transition Subphases
    expect(
      findByLabel('Counterpressing', 'Defensive Transition', 'Counterpressing')
    ).toBeDefined()
    expect(
      findByLabel(
        'Delay & Recovery',
        'Defensive Transition',
        'Delay and recovery'
      )
    ).toBeDefined()

    // Defending Subphases
    expect(findByLabel('Low Block', 'Defending', 'Low Block')).toBeDefined()
    expect(findByLabel('Mid Block', 'Defending', 'Mid Block')).toBeDefined()
    expect(findByLabel('High Block', 'Defending', 'High Block')).toBeDefined()

    // Offensive Transition Subphases
    expect(
      findByLabel('Counterattack', 'Offensive Transition', 'Counterattack')
    ).toBeDefined()
    expect(
      findByLabel('Delayed Attack', 'Offensive Transition', 'Delayed Attack')
    ).toBeDefined()
  })

  it.each([
    ['Counterpressing', 'Defensive Transition', 11],
    ['Delay and recovery', 'Defensive Transition', 15],
    ['Counterattack', 'Offensive Transition', 13],
    ['Delayed Attack', 'Offensive Transition', 13],
  ])(
    'assigns every %s header and tag to %s',
    (subcategory, category, count) => {
      const phaseButtons = buttons.filter(b => b.subcategory === subcategory)
      expect(phaseButtons).toHaveLength(count)
      expect(phaseButtons.filter(b => b.buttonType === 'text')).toHaveLength(1)
      expect(new Set(phaseButtons.map(b => b.category))).toEqual(
        new Set([category])
      )
    }
  )

  it('contains formations, Other, and Unclear labels for all subphases (3rd Level)', () => {
    const subphases = [
      { category: 'Attacking', subcategory: 'Build up' },
      { category: 'Attacking', subcategory: 'Progression' },
      { category: 'Attacking', subcategory: 'Creation' },
      { category: 'Defensive Transition', subcategory: 'Counterpressing' },
      { category: 'Defensive Transition', subcategory: 'Delay and recovery' },
      { category: 'Defending', subcategory: 'Low Block' },
      { category: 'Defending', subcategory: 'Mid Block' },
      { category: 'Defending', subcategory: 'High Block' },
      { category: 'Offensive Transition', subcategory: 'Counterattack' },
      { category: 'Offensive Transition', subcategory: 'Delayed Attack' },
    ]

    for (const sub of subphases) {
      expect(findByLabel('Other', sub.category, sub.subcategory)).toBeDefined()
      // Progression's twelve places hold eleven shapes and Other.
      expect(
        findByLabel('Unclear', sub.category, sub.subcategory) !== undefined
      ).toBe(sub.subcategory !== 'Progression')
    }

    // Specific Team Shapes verification
    expect(findByLabel('4-3-3', 'Attacking', 'Build up')).toBeDefined()
    expect(findByLabel('2-3-5', 'Attacking', 'Progression')).toBeDefined()
    expect(findByLabel('2-3-5', 'Attacking', 'Creation')).toBeDefined()
    expect(
      findByLabel('2-3-5', 'Defensive Transition', 'Counterpressing')
    ).toBeDefined()
    expect(
      findByLabel('4-4-2', 'Defensive Transition', 'Delay and recovery')
    ).toBeDefined()
    expect(findByLabel('5-4-1', 'Defending', 'Low Block')).toBeDefined()
    expect(findByLabel('4-4-2', 'Defending', 'Mid Block')).toBeDefined()
    expect(findByLabel('4-3-3', 'Defending', 'High Block')).toBeDefined()
    expect(
      findByLabel('2-4-4', 'Offensive Transition', 'Counterattack')
    ).toBeDefined()
    expect(
      findByLabel('2-3-5', 'Offensive Transition', 'Delayed Attack')
    ).toBeDefined()
  })

  it('assigns unique ids to every button', () => {
    const ids = buttons.map(b => b.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('assigns unique non-null shortcuts to every button', () => {
    const shortcuts = buttons.map(b => b.shortcut).filter(s => s !== null)
    expect(new Set(shortcuts).size).toBe(shortcuts.length)
  })

  it('verifies specific shortcuts', () => {
    const buildUp = findByLabel('Build Up')
    expect(buildUp!.shortcut).toBe('B')

    const progression = findByLabel('Progression')
    expect(progression!.shortcut).toBe('P')

    const creation = findByLabel('Creation')
    expect(creation!.shortcut).toBe('C')

    const counterpressing = findByLabel('Counterpressing')
    expect(counterpressing!.shortcut).toBe('K')

    const delayAndRecovery = findByLabel('Delay & Recovery')
    expect(delayAndRecovery!.shortcut).toBe('S')

    const lowBlock = findByLabel('Low Block')
    expect(lowBlock!.shortcut).toBe('L')

    const midBlock = findByLabel('Mid Block')
    expect(midBlock!.shortcut).toBe('M')

    const highBlock = findByLabel('High Block')
    expect(highBlock!.shortcut).toBe('H')

    const counterattack = findByLabel('Counterattack')
    expect(counterattack!.shortcut).toBe('A')

    const delayedAttack = findByLabel('Delayed Attack')
    expect(delayedAttack!.shortcut).toBe('D')
  })

  it('marks all 10 subphase header buttons as buttonType text', () => {
    const textHeaders = [
      'Build Up',
      'Progression',
      'Creation',
      'Counterpressing',
      'Delay & Recovery',
      'Low Block',
      'Mid Block',
      'High Block',
      'Counterattack',
      'Delayed Attack',
    ]
    for (const label of textHeaders) {
      const headerBtn = findByLabel(label)
      expect(headerBtn).toBeDefined()
      expect(headerBtn!.buttonType).toBe('text')
    }
  })

  it('orders each subphase’s shapes by number, Other and Unclear last', () => {
    const subphases = new Set(buttons.map(b => b.subcategory))
    for (const subphase of subphases) {
      const tags = buttons
        .filter(b => b.subcategory === subphase && b.buttonType !== 'text')
        .sort((a, b) => a.y - b.y || a.x - b.x)
      const labels = tags.map(b => b.label)
      const shapes = labels.filter(label => /^\d(-\d)+$/.test(label))
      expect(shapes).toEqual(
        [...shapes].sort((a, b) =>
          a.localeCompare(b, undefined, { numeric: true })
        )
      )
      const last = labels.filter(
        label => label === 'Other' || label === 'Unclear'
      )
      expect(labels.slice(-last.length)).toEqual(last)
      if (last.length === 2) {
        const lastRow = tags.slice(-2)
        expect(lastRow[0]?.y).toBe(lastRow[1]?.y)
      }
    }
  })

  it('keeps every button on the canvas and apart from the others', () => {
    for (const [i, a] of buttons.entries()) {
      expect(a.x + a.width).toBeLessThanOrEqual(100)
      expect(a.y + a.height).toBeLessThanOrEqual(100)
      for (const b of buttons.slice(i + 1)) {
        const apart =
          a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y
        expect(apart, `${a.label} overlaps ${b.label}`).toBe(true)
      }
    }
  })
})
