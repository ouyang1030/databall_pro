import type { TFunction } from 'i18next'

export const scopes = [
  'all',
  'fh',
  'sh',
  '0-15',
  '15-30',
  '30-45',
  '45-60',
  '60-75',
  '75-90',
] as const
export type TimeScope = (typeof scopes)[number]
export type PeriodStarts = [number, number][]

export function hasHalves(starts: PeriodStarts) {
  return (
    starts[0]?.[0] === 1 &&
    starts[1]?.[0] === 2 &&
    starts.every(
      ([, time], i) =>
        Number.isFinite(time) && (!i || time > (starts[i - 1]?.[1] ?? Infinity))
    )
  )
}

export function timeLabel(scope: TimeScope, t: TFunction) {
  if (scope === 'all')
    return t('analysis.descriptiveStats.timeFilters.fullMatch')
  if (scope === 'fh')
    return t('analysis.descriptiveStats.timeFilters.firstHalf')
  if (scope === 'sh')
    return t('analysis.descriptiveStats.timeFilters.secondHalf')
  return (
    scope.replace('-', '′ – ') +
    '′' +
    (scope === '30-45' || scope === '75-90' ? '+' : '')
  )
}

// Relative to the observed period start. The last bucket absorbs added time.
function bounds(scope: Exclude<TimeScope, 'all'>): [number, number, number] {
  if (scope === 'fh' || scope === 'sh')
    return [scope === 'fh' ? 1 : 2, 0, Infinity]
  const minute = Number(scope.split('-')[0])
  const offset = minute % 45
  return [
    minute < 45 ? 1 : 2,
    offset * 60,
    offset === 30 ? Infinity : (offset + 15) * 60,
  ]
}
export function timeWindow(
  starts: PeriodStarts,
  scope: TimeScope = 'all'
): [number, number] | null {
  if (scope === 'all') return null
  if (!hasHalves(starts)) return [0, 0]
  const [period, lo, hi] = bounds(scope)
  const origin = starts[period - 1]?.[1] ?? 0
  return [origin + lo, Math.min(origin + hi, starts[period]?.[1] ?? Infinity)]
}
export function inScope(
  row: { period: number; periodSeconds: number },
  scope: TimeScope
) {
  if (scope === 'all') return true
  const [period, lo, hi] = bounds(scope)
  return (
    row.period === period && row.periodSeconds >= lo && row.periodSeconds < hi
  )
}
