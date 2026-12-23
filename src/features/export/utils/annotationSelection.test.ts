import { describe, expect, it } from 'vitest'
import type { Annotation } from '@/lib/bindings'
import { mockAnnotation } from '@/test/mocks'
import {
  annotationsOf,
  annotationText,
  clockText,
  exportSource,
  inOrder,
  spanOf,
} from './annotationSelection'

const own = (change: Partial<Annotation>): Annotation => ({
  ...mockAnnotation,
  ...change,
})
const fifa = (schemeVersion: string, change: Partial<Annotation> = {}) =>
  own({ coderId: 'FIFA', schemeVersion, ...change })

describe('exportSource', () => {
  it('tells the coder and FIFA’s kinds apart', () => {
    expect(exportSource(own({}))).toBe('own')
    // Coded with FIFA's template, but by the user.
    expect(exportSource(own({ schemeVersion: 'FIFA-phase-v2' }))).toBe('own')
    expect(exportSource(fifa('FIFA-phase-v2'))).toBe('phase')
    expect(exportSource(fifa('FIFA-event-v2'))).toBe('event')
    expect(exportSource(fifa('FIFA-player-v2'))).toBe('player')
    expect(exportSource(fifa('FIFA-timeline-v1'))).toBe('legacy')
  })
})

describe('spanOf', () => {
  it('knows a moment from an annotation never ended', () => {
    expect(spanOf(own({ startFrame: 1, endFrame: 5 }))).toBe('interval')
    expect(spanOf(own({ startFrame: 5, endFrame: 5 }))).toBe('point')
    expect(spanOf(own({ startFrame: 5, endFrame: 1 }))).toBe('point')
    expect(spanOf(own({ endFrame: null }))).toBe('open')
    expect(spanOf(fifa('FIFA-event-v2', { endFrame: null }))).toBe('point')
  })
})

describe('order', () => {
  const a = own({ id: 'a', startFrame: 10, endFrame: 20 })
  const b = own({ id: 'b', startFrame: 10, endFrame: null })
  const c = own({ id: 'c', startFrame: 5, endFrame: 50 })
  const d = own({ id: 'd', startFrame: 10, endFrame: 20 })

  it('is by start, end and id, keeping annotations at the same frames', () => {
    expect(inOrder([d, a, b, c]).map(x => x.id)).toEqual(['c', 'b', 'a', 'd'])
  })

  it('of a list is the list’s, each once, without those gone', () => {
    expect(
      annotationsOf(['d', 'gone', 'a', 'd'], [a, b, c, d]).map(x => x.id)
    ).toEqual(['d', 'a'])
  })
})

describe('annotationText', () => {
  it('names the levels once', () => {
    expect(
      annotationText(
        own({ category: 'In Possession', subcategory: 'Build up', label: '' })
      )
    ).toBe('In Possession › Build up')
    expect(
      annotationText(
        fifa('FIFA-event-v2', {
          category: 'THROW IN',
          subcategory: null,
          label: 'THROW IN',
        })
      )
    ).toBe('THROW IN')
  })

  it('names a FIFA player with the action, not the team', () => {
    const player = {
      category: 'Ajax',
      subcategory: '10 Ana',
      label: '',
    }
    expect(
      annotationText(
        fifa('FIFA-player-v2', {
          ...player,
          qualifiers: [
            { group: 'PASS', text: 'Short' },
            { group: null, text: 'Left' },
          ],
        })
      )
    ).toBe('10 Ana › PASS')
    expect(annotationText(fifa('FIFA-player-v2', player))).toBe('10 Ana')
  })
})

describe('clockText', () => {
  it('rounds to a tenth without a sixtieth second', () => {
    expect(clockText(100)).toBe('01:40.0')
    expect(clockText(59.96)).toBe('01:00.0')
    expect(clockText(3661.25)).toBe('1:01:01.3')
  })
})
