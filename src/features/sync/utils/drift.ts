/**
 * Drift rate precision. Real video↔tracking clock drift is ~0.1–0.25 s/h,
 * i.e. a rate like 0.9999308, so the rate needs 7 decimals to be meaningful.
 */
export const DRIFT_DECIMALS = 7

const SCALE = 10 ** DRIFT_DECIMALS

export function roundDriftRate(rate: number): number {
  return Math.round(rate * SCALE) / SCALE
}

/**
 * Three decimals while the rate sits on the ±0.001 step grid; otherwise every
 * decimal it has (up to seven), so a fitted 0.9999308 does not read as 1.000.
 */
export function formatDriftRate(rate: number): string {
  const rounded = roundDriftRate(rate)
  const onStepGrid = rate.toFixed(3)
  return Number(onStepGrid) === rounded ? onStepGrid : String(rounded)
}

/** Parses a typed drift rate; accepts a decimal comma. Null if not a positive number. */
export function parseDriftRate(text: string): number | null {
  const trimmed = text.trim().replace(',', '.')
  if (!/^\d*\.?\d+$|^\d+\.$/.test(trimmed)) return null
  const rate = roundDriftRate(Number(trimmed))
  return Number.isFinite(rate) && rate > 0 ? rate : null
}
