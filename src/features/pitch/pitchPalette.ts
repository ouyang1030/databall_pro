export type PitchAppearance = 'schematic' | 'grass'

export interface PitchPalette {
  readonly outer: string
  readonly field: string
  readonly primaryLine: string
  readonly auxiliaryLine: string
}

export const DEFAULT_PITCH_APPEARANCE: PitchAppearance = 'schematic'

export const PITCH_PALETTES = {
  schematic: {
    outer: '#FFFFFF',
    field: '#FFFFFF',
    primaryLine: '#9CA3AF',
    auxiliaryLine: 'rgba(107, 114, 128, 0.5)',
  },
  grass: {
    outer: '#10A674',
    field: '#10A674',
    primaryLine: 'rgba(255, 255, 255, 0.88)',
    auxiliaryLine: 'rgba(255, 255, 255, 0.36)',
  },
} as const satisfies Record<PitchAppearance, PitchPalette>

export function isPitchAppearance(value: unknown): value is PitchAppearance {
  return value === 'schematic' || value === 'grass'
}

export function getPitchPalette(appearance: PitchAppearance): PitchPalette {
  return PITCH_PALETTES[appearance]
}

export function togglePitchAppearance(
  appearance: PitchAppearance
): PitchAppearance {
  return appearance === 'schematic' ? 'grass' : 'schematic'
}
