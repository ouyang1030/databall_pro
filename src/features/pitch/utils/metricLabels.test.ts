import { afterEach, describe, expect, it } from 'vitest'
import i18n from '@/i18n/config'
import {
  pitchAreaComparisonText,
  pitchFormationLabelText,
  pitchLengthText,
  pitchWidthText,
} from './metricLabels'

const originalLanguage = i18n.language
afterEach(async () => {
  await i18n.changeLanguage(originalLanguage)
})

describe('Pitch canvas and export metric labels', () => {
  it('uses the active language for area, missing values, and dimensions', async () => {
    await i18n.changeLanguage('zh')

    expect(pitchAreaComparisonText(125.24, null)).toBe(
      '主队：125.2 m²   |   客队：无数据'
    )
    expect(pitchWidthText(12.34)).toBe('宽：12.3 米')
    expect(pitchLengthText(8.76)).toBe('长：8.8 米')
    expect(pitchFormationLabelText('3-2-5', 0.864, 'in_possession')).toBe(
      '3-2-5 · 控球  (86%)'
    )
    expect(pitchFormationLabelText('4-4-2', 0.91, 'out_of_possession')).toBe(
      '4-4-2 · 无球  (91%)'
    )
    expect(pitchFormationLabelText('4-3-3', 0.8, 'all')).toBe('4-3-3  (80%)')
  })
})
