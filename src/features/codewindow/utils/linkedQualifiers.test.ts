import { describe, expect, it } from 'vitest'
import type { CodeButton } from '@/lib/bindings'
import { codesOf, isButtonShown, type LinkView } from './linkedQualifiers'

function button(overrides: Partial<CodeButton>): CodeButton {
  return {
    id: overrides.label ?? 'button',
    label: 'Won',
    color: '#123456',
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    category: '',
    subcategory: null,
    parentId: null,
    shortcut: null,
    zIndex: 0,
    ...overrides,
  }
}

const scorer = button({
  id: 'scorer',
  label: 'Ana',
  buttonType: 'qualifier',
  qualifierGroup: 'GOALSCORER',
  linkedCodes: [' GOAL ', 'AAA_GOAL'],
})
const goal = button({ id: 'goal', label: 'GOAL', category: 'GOAL' })
const phase = button({
  id: 'phase',
  label: 'BUILD UP',
  category: 'In Possession',
  subcategory: 'BUILD UP',
})
const use = (targetCodes: string[] | null): LinkView => ({
  isEditMode: false,
  targetCodes,
  selectedButtons: [],
})
const edit = (selectedButtons: CodeButton[]): LinkView => ({
  isEditMode: true,
  targetCodes: null,
  selectedButtons,
})

describe('Linked qualifier buttons', () => {
  it('names a code by its category, subcategory and label', () => {
    expect(
      codesOf({ category: ' Home FC ', subcategory: '10 Ana', label: '' })
    ).toEqual(['Home FC', '10 Ana'])
  })

  it('always shows unlinked buttons, and links hide no code button', () => {
    const unlinked = button({ buttonType: 'qualifier', linkedCodes: [] })
    const linkedTag = button({ category: 'Pass', linkedCodes: ['GOAL'] })
    for (const view of [use(null), edit([])]) {
      expect(isButtonShown(unlinked, view)).toBe(true)
      expect(isButtonShown(linkedTag, view)).toBe(true)
      expect(isButtonShown(goal, view)).toBe(true)
    }
  })

  it('shows a linked text header with its group, as a qualifier button', () => {
    const header = button({
      id: 'header',
      label: 'GOALSCORER',
      buttonType: 'text',
      linkedCodes: ['GOAL'],
    })
    expect(isButtonShown(header, use(['GOAL']))).toBe(true)
    expect(isButtonShown(header, use(['THROW IN']))).toBe(false)
    expect(isButtonShown(header, edit([goal]))).toBe(true)
    expect(isButtonShown(header, edit([]))).toBe(false)
  })

  it('shows a linked button in Use mode while the target has one of its codes', () => {
    expect(isButtonShown(scorer, use(['GOAL']))).toBe(true)
    // An imported FIFA row names the code with its team.
    expect(isButtonShown(scorer, use(['AAA_GOAL']))).toBe(true)
    expect(isButtonShown(scorer, use(['THROW IN']))).toBe(false)
    expect(isButtonShown(scorer, use(null))).toBe(false)
    // Any of the target's category, subcategory and label can match.
    const keeper = button({
      buttonType: 'qualifier',
      linkedCodes: ['1 Ana'],
    })
    expect(isButtonShown(keeper, use(codesOf(phase)))).toBe(false)
    expect(
      isButtonShown(
        keeper,
        use(codesOf({ category: 'Home FC', subcategory: '1 Ana', label: '' }))
      )
    ).toBe(true)
  })

  it('shows a linked button in Edit mode for a selected code, or itself', () => {
    expect(isButtonShown(scorer, edit([]))).toBe(false)
    expect(isButtonShown(scorer, edit([goal]))).toBe(true)
    expect(isButtonShown(scorer, edit([phase]))).toBe(false)
    expect(isButtonShown(scorer, edit([scorer]))).toBe(true)
    // A heading or another qualifier named like the code does not count.
    const heading = button({
      label: 'GOAL',
      category: 'GOAL',
      buttonType: 'text',
    })
    const other = button({
      id: 'other',
      label: 'GOAL',
      buttonType: 'qualifier',
    })
    expect(isButtonShown(scorer, edit([heading, other]))).toBe(false)
  })
})
