/**
 * Shared arrow-look constants for the three arrow tools (straight, dribble,
 * lob). The toolbar settings box and the selected-effect properties editor
 * both draw from these so the vocabulary stays identical everywhere.
 */

/** The three stroke-width presets. Stored as a plain pixel `width` on the
 *  effect; the UI offers only these three so widths stay consistent. */
export const ARROW_WIDTH_PRESETS = [
  { key: 'thin', width: 2, i18nKey: 'telestration.vfx.arrowWidthThin' },
  { key: 'medium', width: 4, i18nKey: 'telestration.vfx.arrowWidthMedium' },
  { key: 'thick', width: 7, i18nKey: 'telestration.vfx.arrowWidthThick' },
] as const

export type ArrowWidthKey = (typeof ARROW_WIDTH_PRESETS)[number]['key']

/** Default arrow width (medium). */
export const DEFAULT_ARROW_WIDTH = 4

/** The preset whose width is closest to `width` — for highlighting the
 *  active button when an effect carries a non-preset legacy width. */
export function nearestWidthKey(width: number): ArrowWidthKey {
  let best: (typeof ARROW_WIDTH_PRESETS)[number] = ARROW_WIDTH_PRESETS[0]
  for (const p of ARROW_WIDTH_PRESETS) {
    if (Math.abs(p.width - width) < Math.abs(best.width - width)) best = p
  }
  return best.key
}

const SHAFT_M_PER_WIDTH = 0.13

/**
 * Map an arrow width preset to the lob arrow's pitch-metre shaft width, so the
 * three arrow tools share one width control. Kept in a legible band.
 */
export function widthToShaftM(width: number): number {
  return Math.min(Math.max(width * SHAFT_M_PER_WIDTH, 0.3), 1.1)
}

/** The width that gives a lob of this shaft, to show which one it has. */
export function shaftMToWidth(shaftWidthM: number): number {
  return shaftWidthM / SHAFT_M_PER_WIDTH
}
