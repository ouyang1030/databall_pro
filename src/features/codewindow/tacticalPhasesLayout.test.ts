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

  it('has exactly 48 buttons', () => {
    expect(buttons.length).toBe(48)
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

    expect(attackingCount).toBe(15) // Build Up (1+4) + Progression (1+4) + Creation (1+4)
    expect(attackingTransCount).toBe(9) // Counterpressing (1+3) + Delay and recovery (1+4)
    expect(defendingCount).toBe(15) // Low Block (1+4) + Mid Block (1+4) + High Block (1+4)
    expect(defendingTransCount).toBe(9) // Counterattack (1+4) + Delayed Attack (1+3)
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

  it('contains formations and actions (3rd Level)', () => {
    // Build Up
    expect(findByLabel('4-3-3', 'Attacking', 'Build up')).toBeDefined()
    expect(findByLabel('3-5-2', 'Attacking', 'Build up')).toBeDefined()

    // Low Block
    expect(findByLabel('5-4-1', 'Defending', 'Low Block')).toBeDefined()
    expect(findByLabel('4-4-2', 'Defending', 'Low Block')).toBeDefined()

    // High Block
    expect(findByLabel('3-4-3', 'Defending', 'High Block')).toBeDefined()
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
})
