import i18n from '@/i18n/config'
import type { ResolvedFormationPhase } from './formation'

export function pitchAreaComparisonText(
  homeArea: number | null,
  awayArea: number | null
): string {
  const areaText = (area: number | null) =>
    area === null
      ? i18n.t('pitch.metrics.notAvailable')
      : `${area.toFixed(1)} m²`
  return i18n.t('pitch.metrics.areaComparison', {
    homeArea: areaText(homeArea),
    awayArea: areaText(awayArea),
  })
}

export function pitchWidthText(widthMeters: number): string {
  return i18n.t('pitch.metrics.width', { value: widthMeters.toFixed(1) })
}

export function pitchLengthText(lengthMeters: number): string {
  return i18n.t('pitch.metrics.length', { value: lengthMeters.toFixed(1) })
}

export function pitchFormationLabelText(
  label: string,
  confidence: number,
  phase: ResolvedFormationPhase
): string {
  const pct = Math.round(confidence * 100)
  if (phase === 'in_possession') {
    const tag = i18n.t('pitch.formation.phaseShortIp', { defaultValue: 'IP' })
    return `${label} · ${tag}  (${pct}%)`
  }
  if (phase === 'out_of_possession') {
    const tag = i18n.t('pitch.formation.phaseShortOop', { defaultValue: 'OOP' })
    return `${label} · ${tag}  (${pct}%)`
  }
  return `${label}  (${pct}%)`
}
