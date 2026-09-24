import { describe, expect, it } from 'vitest'
import type { CodeButton } from '@/lib/bindings'
import { createTagColors } from './tagColors'

function button(
  category: string,
  subcategory: string | null,
  label: string,
  color: string,
  buttonType = 'tag'
): CodeButton {
  return {
    id: `${category}-${subcategory}-${label}`,
    category,
    subcategory,
    label,
    color,
    buttonType,
    parentId: null,
    shortcut: null,
    x: 0,
    y: 0,
    width: 100,
    height: 40,
    zIndex: 0,
  }
}

describe('Tag colors in descriptive statistics', () => {
  it('uses the first real Tag at each level and matches labels by full path', () => {
    const colors = createTagColors([
      button('Attack', 'Pass', 'Short', '#999999', 'text'),
      button('Attack', 'Pass', 'Short', '#ff0000'),
      button('Attack', 'Pass', 'Long', '#00ff00'),
      button('Defense', 'Pass', 'Short', '#0000ff'),
    ])

    expect(colors.forPath(['Attack'])).toBe('#ff0000')
    expect(colors.forPath(['Attack', 'Pass'])).toBe('#ff0000')
    expect(colors.forPath(['Attack', 'Pass', 'Long'])).toBe('#00ff00')
    expect(colors.forPath(['Defense', 'Pass', 'Short'])).toBe('#0000ff')
  })

  it('inherits an ancestor color and gives unmatched categories stable colors', () => {
    const colors = createTagColors([
      button('Attack', 'Pass', 'Short', '#ff0000'),
    ])

    expect(colors.forPath(['Attack', 'Unknown', 'Other'])).toBe('#ff0000')
    expect(colors.forPath(['Missing', 'A'])).toBe(
      colors.forPath(['Missing', 'B'])
    )
    expect(colors.forPath(['Missing'])).toBe(
      createTagColors([]).forPath(['Missing'])
    )
  })

  it('uses the Tag color for annotations without a subcategory', () => {
    const colors = createTagColors([
      button('Defense', null, 'Tackle', '#123456'),
    ])

    expect(colors.forPath(['Defense', 'Uncategorized', 'Tackle'])).toBe(
      '#123456'
    )
  })

  it('updates Sunburst colors when a Tag color changes', () => {
    const before = createTagColors([
      button('Attack', 'Pass', 'Short', '#ff0000'),
    ])
    const after = createTagColors([
      button('Attack', 'Pass', 'Short', '#00ff00'),
    ])

    expect(before.forPath(['Attack', 'Pass', 'Short'])).toBe('#ff0000')
    expect(after.forPath(['Attack', 'Pass', 'Short'])).toBe('#00ff00')
  })
})
