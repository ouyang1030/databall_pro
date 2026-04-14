import { describe, it, expect } from 'vitest'
import { getContrastColor } from './color-contrast'

describe('getContrastColor', () => {
  it('returns white text on a dark background', () => {
    expect(getContrastColor('#000000')).toBe('#FFFFFF')
    expect(getContrastColor('#1a1a1a')).toBe('#FFFFFF')
    expect(getContrastColor('#EF4444')).toBe('#FFFFFF') // red — luminance ~0.47
    expect(getContrastColor('#4338CA')).toBe('#FFFFFF') // deep indigo
  })

  it('returns black text on a light background', () => {
    expect(getContrastColor('#FFFFFF')).toBe('#000000')
    expect(getContrastColor('#F0F0F0')).toBe('#000000')
    expect(getContrastColor('#53EAD3')).toBe('#000000') // Goal Kick teal
    expect(getContrastColor('#FBBF24')).toBe('#000000') // amber
    expect(getContrastColor('#4ADE80'.toLowerCase())).toBe('#000000') // green
    expect(getContrastColor('#60A5FA')).toBe('#000000') // blue
  })

  it('accepts hex with or without leading #', () => {
    expect(getContrastColor('FFFFFF')).toBe('#000000')
    expect(getContrastColor('000000')).toBe('#FFFFFF')
  })

  it('falls back to white for invalid hex strings', () => {
    expect(getContrastColor('#xyz')).toBe('#FFFFFF') // < 6 chars
    expect(getContrastColor('#GGGGGG')).toBe('#FFFFFF') // NaN parses
    expect(getContrastColor('')).toBe('#FFFFFF')
  })
})
