import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  DEFAULT_PITCH_APPEARANCE,
  getPitchPalette,
  isPitchAppearance,
  togglePitchAppearance,
} from './pitchPalette'

describe('pitchPalette', () => {
  it('defaults to the existing schematic appearance', () => {
    expect(DEFAULT_PITCH_APPEARANCE).toBe('schematic')
    expect(getPitchPalette(DEFAULT_PITCH_APPEARANCE)).toEqual({
      outer: '#FFFFFF',
      field: '#FFFFFF',
      primaryLine: '#9CA3AF',
      auxiliaryLine: 'rgba(107, 114, 128, 0.5)',
    })
  })

  it('uses a distinct grass field, margin, and line hierarchy', () => {
    expect(getPitchPalette('grass')).toEqual({
      outer: '#10A674',
      field: '#10A674',
      primaryLine: 'rgba(255, 255, 255, 0.88)',
      auxiliaryLine: 'rgba(255, 255, 255, 0.36)',
    })
  })

  it('toggles directly between both appearances', () => {
    expect(togglePitchAppearance('schematic')).toBe('grass')
    expect(togglePitchAppearance('grass')).toBe('schematic')
  })

  it('rejects unknown persisted values', () => {
    expect(isPitchAppearance('schematic')).toBe(true)
    expect(isPitchAppearance('grass')).toBe(true)
    expect(isPitchAppearance('dark')).toBe(false)
    expect(isPitchAppearance(undefined)).toBe(false)
  })

  it('keeps palette rendering outside the imperative animation layer', () => {
    const canvasSource = readFileSync(
      resolve(process.cwd(), 'src/features/pitch/components/PitchCanvas.tsx'),
      'utf8'
    )

    expect(canvasSource).toContain('<Layer listening={false}>')
    // The callback is wrapped so Konva's frame object cannot arrive as
    // `updateFrame`'s override-time argument.
    expect(canvasSource).toMatch(
      /new Konva\.Animation\(\(\) => updateFrame\(\), layer\)[\s\S]{0,300}\}, \[width, height\]\)/
    )
  })
})
