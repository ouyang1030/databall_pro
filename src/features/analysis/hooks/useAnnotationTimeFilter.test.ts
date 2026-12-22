import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { mockAnnotation } from '@/test/mocks'
import { useAnnotationTimeFilter } from './useAnnotationTimeFilter'

vi.mock('@/shared/stores/annotationStore', () => ({
  useAnnotationStore: (selector: (state: unknown) => unknown) =>
    selector({
      annotations: [
        {
          ...mockAnnotation,
          category: 'Attack',
          subcategory: 'Pass',
          label: 'Long',
          startFrame: 25,
          endFrame: 75,
        },
        {
          ...mockAnnotation,
          category: 'Attack',
          subcategory: 'Pass',
          label: 'Open',
          startFrame: 100,
          endFrame: null,
        },
        {
          ...mockAnnotation,
          category: 'Defend',
          team: 'home',
          startFrame: 0,
          endFrame: 25,
        },
        {
          ...mockAnnotation,
          category: 'Defend',
          startFrame: 50,
          endFrame: 75,
        },
      ],
    }),
}))
vi.mock('@/shared/stores/codeWindowStore', () => ({
  useCodeWindowStore: (selector: (state: unknown) => unknown) =>
    selector({
      layout: {
        buttons: [
          { category: 'Attack', subcategory: 'Pass', label: 'Long' },
          { category: 'Defend', subcategory: 'Press', label: 'High' },
          { category: 'Header', buttonType: 'text' },
          { category: 'Outcome', buttonType: 'qualifier' },
          { category: '', subcategory: null, label: 'Unfiled' },
          { category: 'Attack', subcategory: '', label: 'Shot' },
          { category: 'Attack', subcategory: 'Pass', label: ' ' },
          { category: 'Attack', subcategory: 'Pass', label: 'Long' },
        ],
      },
    }),
}))
vi.mock('@/shared/stores/playbackStore', () => ({
  usePlaybackStore: (selector: (state: unknown) => unknown) =>
    selector({ fps: 25, frameIndex: { fps: 25, count: 0, ptsMs: [] } }),
}))
vi.mock('@/shared/stores/trackingStore', () => ({
  useTrackingStore: (selector: (state: unknown) => unknown) =>
    selector({ syncOffset: 4, driftRate: 1.2 }),
}))

describe('annotation time filter', () => {
  it('only offers distinct, nonblank tag values at each level', () => {
    const { result } = renderHook(() => useAnnotationTimeFilter())
    expect(result.current.categories).toEqual(['Attack', 'Defend'])
    act(() => result.current.setCategoryFilter('Attack'))
    expect(result.current.subcategories).toEqual(['Pass'])
    act(() => result.current.setSubcategoryFilter('Pass'))
    expect(result.current.labels).toEqual(['Long'])
  })

  it('converts video frames to data seconds and excludes unfinished annotations', () => {
    const { result } = renderHook(() => useAnnotationTimeFilter())
    expect(result.current.computeTimeRanges()).toBeNull()
    act(() => result.current.setCategoryFilter('Attack'))
    expect(result.current.computeTimeRanges()).toEqual([[5.2, 7.6]])
    expect(result.current.subcategories).toEqual(['Pass'])
    act(() => result.current.setSubcategoryFilter('Pass'))
    expect(result.current.labels).toEqual(['Long'])
    act(() => result.current.setLabelFilter('missing'))
    expect(result.current.computeTimeRanges()).toEqual([])
    act(() => result.current.resetFilters())
    expect(result.current.computeTimeRanges()).toBeNull()
    expect(result.current.subcategoryFilter).toBe('all')
    expect(result.current.labelFilter).toBe('all')
  })

  it('gives annotations with a team that team’s time, those without both teams’', () => {
    const { result } = renderHook(() => useAnnotationTimeFilter())
    act(() => result.current.setCategoryFilter('Defend'))
    expect(result.current.computeTimeRanges('home')).toEqual([
      [4, 5.2],
      [6.4, 7.6],
    ])
    expect(result.current.computeTimeRanges('away')).toEqual([[6.4, 7.6]])
    expect(result.current.computeTimeRanges(null)).toEqual([[6.4, 7.6]])
  })
})
