import { describe, it, expect } from 'vitest'
import { DEFAULT_CODE_WINDOW_LAYOUT } from './defaultLayout'

describe('DEFAULT_CODE_WINDOW_LAYOUT', () => {
  const buttons = DEFAULT_CODE_WINDOW_LAYOUT.buttons
  const findByLabel = (label: string) => buttons.find(b => b.label === label)

  it('declares layout version 1.0', () => {
    expect(DEFAULT_CODE_WINDOW_LAYOUT.version).toBe('1.0')
  })

  it('includes a Goal Kick button next to Corner Kick with the new teal color', () => {
    const goalKick = findByLabel('Goal Kick')
    expect(goalKick).toBeDefined()
    expect(goalKick!.color).toBe('#53EAD3')
    expect(goalKick!.shortcut).toBe('O')
    expect(goalKick!.category).toBe('Set Pieces')
    expect(goalKick!.subcategory).toBe('Goal Kick')
    expect(goalKick!.x).toBe(22)
    expect(goalKick!.y).toBe(32)
  })

  it('keeps Corner Kick on the same row as Goal Kick', () => {
    const corner = findByLabel('Corner Kick')
    const goal = findByLabel('Goal Kick')
    expect(corner).toBeDefined()
    expect(goal).toBeDefined()
    expect(corner!.color).toBe('#D946EF')
    expect(corner!.y).toBe(goal!.y)
    expect(corner!.x).toBeLessThan(goal!.x)
  })

  it('spells possession as FIFA does', () => {
    expect(buttons.some(b => b.category === 'In-Possession')).toBe(false)
    expect(findByLabel('Short Pass')).toMatchObject({
      category: 'In Possession',
      subcategory: 'Build Up',
    })
    expect(buttons.filter(b => b.category === 'In Possession')).toHaveLength(4)
  })

  it('assigns Long Ball to Offensive Transition', () => {
    const longBall = findByLabel('Long Ball')
    expect(longBall).toBeDefined()
    expect(longBall!.category).toBe('Offensive Transition')
    expect(longBall!.subcategory).toBe('Counterattack')
  })

  it('assigns unique ids to every default button', () => {
    const ids = buttons.map(b => b.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('assigns unique shortcuts to every default button', () => {
    const shortcuts = buttons.map(b => b.shortcut)
    expect(new Set(shortcuts).size).toBe(shortcuts.length)
  })
})
