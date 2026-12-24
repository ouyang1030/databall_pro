/**
 * Hex colour helpers shared by drawers and the store.
 *
 * Lives in `lib/` (not `drawers/`) so non-drawer code can use the same
 * parsing without an awkward import direction.  Handles every form the
 * effect schema accepts — `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, and
 * `rgb()` / `rgba()` with comma or space separators; other inputs (e.g. already-rgba strings,
 * named colours) flow through unchanged so callers can pipe arbitrary
 * CSS colour strings without sniffing.
 */

/** Parse a CSS hex literal into 8-bit RGB components, or null if not hex.
 *  A 4- or 8-digit literal's alpha is ignored: callers apply their own. */
export function parseHex(color: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color.trim())
  if (!m) return null
  const raw = m[1] ?? ''
  const hex =
    raw.length <= 4
      ? raw
          .split('')
          .map(c => c + c)
          .join('')
      : raw
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
  ]
}

/**
 * Re-tint a `#rgb` / `#rrggbb` hex colour with a runtime alpha,
 * returning an `rgba(r, g, b, a)` string.  Falls back to the input
 * string if it isn't a hex literal (so existing `rgba(…)` / named
 * colours pass through unchanged).
 */
export function colorWithAlpha(color: string, alpha: number): string {
  const rgb = parseHex(color)
  if (!rgb) return color
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`
}

/** Parse a hex literal OR an `rgb()` / `rgba()` string into 8-bit RGB,
 *  or null if neither. Broader than {@link parseHex} for callers that
 *  receive an already-alpha'd effect colour. */
export function parseRgb(color: string): [number, number, number] | null {
  const hex = parseHex(color)
  if (hex) return hex
  const m = /^rgba?\(\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)/i.exec(
    color.trim()
  )
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

/** `hex` with the alpha `color` has: a drawing in another colour, as see-through
 *  as before. */
export function recolored(color: string, hex: string): string {
  const alpha = /^rgba\(.*[,\s/]([\d.]+)\s*\)$/i.exec(color.trim())?.[1]
  return alpha === undefined ? hex : colorWithAlpha(hex, Number(alpha))
}

/** Whether two colours are the same but for their alpha. */
export function sameRgb(a: string, b: string): boolean {
  const [x, y] = [parseRgb(a), parseRgb(b)]
  return x !== null && y !== null && x.every((v, i) => v === y[i])
}

/**
 * Re-alpha any hex / rgb() / rgba() colour to `rgba(r, g, b, a)`. Unlike
 * {@link colorWithAlpha} this also re-alphas an existing rgba string (whose
 * own alpha it discards), so a stored effect colour can be faded for a
 * gradient. Unparseable inputs pass through unchanged.
 */
export function withAlpha(color: string, alpha: number): string {
  const rgb = parseRgb(color)
  if (!rgb) return color
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`
}

/**
 * Multiply each channel by `factor` (default 0.55 ≈ "−45% lightness").
 * Used for stroke colours that should sit darker than the fill of the
 * same effect.  Returns a CSS rgb() string; non-hex inputs degrade to
 * a dark translucent grey so callers always get a stroke that reads.
 */
export function darkenHex(color: string, factor = 0.55): string {
  const rgb = parseRgb(color)
  if (!rgb) return 'rgba(0, 0, 0, 0.55)'
  const dim = (n: number) => Math.max(0, Math.min(255, Math.floor(n * factor)))
  return `rgb(${dim(rgb[0])}, ${dim(rgb[1])}, ${dim(rgb[2])})`
}
