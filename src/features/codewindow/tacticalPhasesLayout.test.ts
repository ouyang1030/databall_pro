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

  it('has exactly 70 buttons', () => {
    expect(buttons.length).toBe(70)
  })

  it('contains the four core main phases (1st Level)', () => {
    const attackingCount = buttons.filter(
      b => b.category === 'Attacking'
    ).length
    const attackingTransCount = buttons.filter(
      b => b.category === 'Attacking Transition'
    ).length
    const defendingCount = buttons.filter(
      b => b.category === 'Defending'
    ).length
    const defendingTransCount = buttons.filter(
      b => b.category === 'Defending Transition'
    ).length

    expect(attackingCount).toBe(21) // Build Up (1+4+2) + Progression (1+4+2) + Creation (1+4+2)
    expect(attackingTransCount).toBe(14) // Counterpressing (1+4+2) + Delay & Recovery (1+4+2)
    expect(defendingCount).toBe(21) // Low Block (1+4+2) + Mid Block (1+4+2) + High Block (1+4+2)
    expect(defendingTransCount).toBe(14) // Counterattack (1+4+2) + Delayed Attack (1+4+2)
  })

  it('contains the correct subphases (2nd Level)', () => {
    // Attacking Subphases
    expect(findByLabel('Build Up', 'Attacking', 'Build up')).toBeDefined()
    expect(findByLabel('Progression', 'Attacking', 'Progression')).toBeDefined()
    expect(findByLabel('Creation', 'Attacking', 'Creation')).toBeDefined()

    // Attacking Transition Subphases
    expect(
      findByLabel('Counterpressing', 'Attacking Transition', 'Counterpressing')
    ).toBeDefined()
    expect(
      findByLabel(
        'Delay & Recovery',
        'Attacking Transition',
        'Delay and recovery'
      )
    ).toBeDefined()

    // Defending Subphases
    expect(findByLabel('Low Block', 'Defending', 'Low Block')).toBeDefined()
    expect(findByLabel('Mid Block', 'Defending', 'Mid Block')).toBeDefined()
    expect(findByLabel('High Block', 'Defending', 'High Block')).toBeDefined()

    // Defending Transition Subphases
    expect(
      findByLabel('Counterattack', 'Defending Transition', 'Counterattack')
    ).toBeDefined()
    expect(
      findByLabel('Delayed Attack', 'Defending Transition', 'Delayed Attack')
    ).toBeDefined()
  })

  it('contains formations, Other, and Unclear labels for all subphases (3rd Level)', () => {
    const subphases = [
      { category: 'Attacking', subcategory: 'Build up' },
      { category: 'Attacking', subcategory: 'Progression' },
      { category: 'Attacking', subcategory: 'Creation' },
      { category: 'Attacking Transition', subcategory: 'Counterpressing' },
      { category: 'Attacking Transition', subcategory: 'Delay and recovery' },
      { category: 'Defending', subcategory: 'Low Block' },
      { category: 'Defending', subcategory: 'Mid Block' },
      { category: 'Defending', subcategory: 'High Block' },
      { category: 'Defending Transition', subcategory: 'Counterattack' },
      { category: 'Defending Transition', subcategory: 'Delayed Attack' },
    ]

    for (const sub of subphases) {
      expect(findByLabel('Other', sub.category, sub.subcategory)).toBeDefined()
      expect(
        findByLabel('Unclear', sub.category, sub.subcategory)
      ).toBeDefined()
    }

    // Specific Team Shapes verification
    expect(findByLabel('4-3-3', 'Attacking', 'Build up')).toBeDefined()
    expect(findByLabel('2-3-5', 'Attacking', 'Progression')).toBeDefined()
    expect(findByLabel('2-3-5', 'Attacking', 'Creation')).toBeDefined()
    expect(
      findByLabel('2-3-5', 'Attacking Transition', 'Counterpressing')
    ).toBeDefined()
    expect(
      findByLabel('4-4-2', 'Attacking Transition', 'Delay and recovery')
    ).toBeDefined()
    expect(findByLabel('5-4-1', 'Defending', 'Low Block')).toBeDefined()
    expect(findByLabel('4-4-2', 'Defending', 'Mid Block')).toBeDefined()
    expect(findByLabel('4-3-3', 'Defending', 'High Block')).toBeDefined()
    expect(
      findByLabel('2-4-4', 'Defending Transition', 'Counterattack')
    ).toBeDefined()
    expect(
      findByLabel('2-3-5', 'Defending Transition', 'Delayed Attack')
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
})
