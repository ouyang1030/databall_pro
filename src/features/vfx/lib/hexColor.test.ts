import { describe, expect, it } from 'vitest'

import { colorWithAlpha, darkenHex, parseHex } from './hexColor'

describe('parseHex', () => {
  it('parses 6-digit hex', () => {
    expect(parseHex('#facc15')).toEqual([250, 204, 21])
  })

  it('expands 3-digit hex to 6-digit', () => {
    expect(parseHex('#abc')).toEqual([0xaa, 0xbb, 0xcc])
    expect(parseHex('#fff')).toEqual([255, 255, 255])
  })

  it('is case-insensitive', () => {
    expect(parseHex('#FACC15')).toEqual([250, 204, 21])
  })

  it('tolerates leading / trailing whitespace', () => {
    expect(parseHex('  #facc15 ')).toEqual([250, 204, 21])
  })

  it('returns null for non-hex strings', () => {
    expect(parseHex('rgba(0,0,0,1)')).toBeNull()
    expect(parseHex('red')).toBeNull()
    expect(parseHex('#xyz')).toBeNull()
    expect(parseHex('#12345')).toBeNull() // wrong digit count
    expect(parseHex('')).toBeNull()
  })
})

describe('colorWithAlpha', () => {
  it('produces rgba() from 6-digit hex', () => {
    expect(colorWithAlpha('#facc15', 0.5)).toBe('rgba(250, 204, 21, 0.5)')
  })

  it('produces rgba() from 3-digit hex', () => {
    expect(colorWithAlpha('#fff', 0.25)).toBe('rgba(255, 255, 255, 0.25)')
  })

  it('passes non-hex inputs through unchanged', () => {
    expect(colorWithAlpha('rgba(1,2,3,1)', 0.5)).toBe('rgba(1,2,3,1)')
    expect(colorWithAlpha('red', 0.5)).toBe('red')
  })
})

describe('darkenHex', () => {
  it('multiplies each channel by the factor', () => {
    // 250 * 0.55 = 137.5 → floor → 137
    expect(darkenHex('#facc15')).toBe('rgb(137, 112, 11)')
  })

  it('accepts a custom factor', () => {
    expect(darkenHex('#ffffff', 0.5)).toBe('rgb(127, 127, 127)')
  })

  it('clamps to [0, 255]', () => {
    // factor > 1 would otherwise blow past 255.
    expect(darkenHex('#ffffff', 2)).toBe('rgb(255, 255, 255)')
  })

  it('returns a safe fallback for non-hex input', () => {
    expect(darkenHex('red')).toBe('rgba(0, 0, 0, 0.55)')
  })
})
