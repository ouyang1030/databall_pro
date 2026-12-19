import { describe, expect, it } from 'vitest'
import type { CodeButton, Qualifier } from '@/lib/bindings'
import {
  buttonQualifier,
  isQualifierButton,
  qualifierLabel,
  qualifierSummary,
  sameQualifier,
  toggledQualifiers,
} from './qualifiers'
import { codeButtonTag } from './annotationTag'

const button = (overrides: Partial<CodeButton>): CodeButton => ({
  id: 'q',
  label: ' Won ',
  color: '#607D8B',
  x: 0,
  y: 0,
  width: 10,
  height: 5,
  category: '',
  subcategory: null,
  parentId: null,
  shortcut: null,
  zIndex: 0,
  buttonType: 'qualifier',
  qualifierGroup: ' Outcome ',
  ...overrides,
})
const won: Qualifier = { group: 'Outcome', text: 'Won' }
const lost: Qualifier = { group: 'Outcome', text: 'Lost' }
const ten: Qualifier = { group: 'Player', text: '10' }
const review: Qualifier = { group: null, text: 'Review' }

describe('qualifier buttons', () => {
  it('attach a trimmed qualifier, a blank group being none', () => {
    expect(buttonQualifier(button({}))).toEqual(won)
    expect(buttonQualifier(button({ qualifierGroup: '  ' }))).toEqual({
      group: null,
      text: 'Won',
    })
    expect(buttonQualifier(button({ qualifierGroup: undefined }))).toEqual({
      group: null,
      text: 'Won',
    })
  })

  it('are told apart from tag buttons, which alone record', () => {
    expect(isQualifierButton(button({}))).toBe(true)
    expect(isQualifierButton(button({ buttonType: 'tag' }))).toBe(false)
    expect(codeButtonTag(button({}))).toBeNull()
    expect(codeButtonTag(button({ buttonType: null, category: 'A' }))).toEqual({
      category: 'A',
      subcategory: null,
      label: ' Won ',
    })
  })
})

describe('toggledQualifiers', () => {
  it('adds a missing qualifier last and removes a present one', () => {
    expect(toggledQualifiers([ten], won, false)).toEqual([ten, won])
    expect(toggledQualifiers([won, ten], won, false)).toEqual([ten])
  })

  it('drops the rest of the group for a button that replaces it', () => {
    expect(toggledQualifiers([won, ten], lost, true)).toEqual([ten, lost])
    expect(toggledQualifiers([won, ten], lost, false)).toEqual([won, ten, lost])
  })

  it('treats qualifiers without a group as one group of their own', () => {
    const other: Qualifier = { group: null, text: 'Clip' }
    expect(toggledQualifiers([review, won], other, true)).toEqual([won, other])
  })
})

describe('labels and summaries', () => {
  it('write a group before its text', () => {
    expect(qualifierLabel(won)).toBe('Outcome: Won')
    expect(qualifierLabel(review)).toBe('Review')
    expect(sameQualifier(won, { group: 'Outcome', text: 'Won' })).toBe(true)
    expect(sameQualifier(review, { group: null, text: 'Review' })).toBe(true)
    expect(sameQualifier(won, lost)).toBe(false)
  })

  it('show at most eight and count the rest', () => {
    const many = Array.from({ length: 10 }, (_, i) => ({
      group: null,
      text: `q${i}`,
    }))
    expect(qualifierSummary(many)).toBe(
      'q0 · q1 · q2 · q3 · q4 · q5 · q6 · q7 · +2'
    )
    expect(qualifierSummary([])).toBe('')
  })
})
