import type { TFunction } from 'i18next'
import type { FifaRowKind } from '@/lib/bindings'
import { sameChoice, type QualifierChoice } from './qualifierFilter'
import type { CodeChoice, CodePath, TimelineFilter } from './timelineFilter'

/** The heading of one source's codes. */
export function sourceName(source: FifaRowKind | null, t: TFunction): string {
  switch (source) {
    case 'phase':
      return t('analysis.stats.fifaPhases')
    case 'event':
      return t('analysis.stats.fifaEvents')
    case 'player':
      return t('analysis.stats.fifaPlayers')
    default:
      return t('analysis.stats.myAnnotations')
  }
}

/** The names of a code from the top: `Build up › Short pass`. */
export function codePathText(path: CodePath, t: TFunction): string {
  return path
    .flatMap((name, level) => {
      if (name === null) return []
      if (name) return [name]
      return [
        level === 0 ? t('timeline.uncategorized') : t('timeline.filter.none'),
      ]
    })
    .join(' › ')
}

const codeText = ({ source, path }: CodeChoice, t: TFunction) =>
  source === null
    ? codePathText(path, t)
    : `${sourceName(source, t)}: ${codePathText(path, t)}`

const groupText = (group: string | null, t: TFunction) =>
  group ?? t('qualifiers.ungrouped')
const choiceText = (choice: QualifierChoice, t: TFunction) =>
  choice.text ?? t('timeline.filter.none')

export interface FilterPart {
  key: string
  text: string
  /** The filter without this part. */
  without: TimelineFilter
}

/** Each choice of the filter in words, to be undone one by one. */
export function filterParts(
  filter: TimelineFilter,
  t: TFunction
): FilterPart[] {
  return [
    ...filter.codes.map(code => ({
      key: JSON.stringify(code),
      text: codeText(code, t),
      without: { ...filter, codes: filter.codes.filter(c => c !== code) },
    })),
    ...filter.qualifiers.map(choice => ({
      key: JSON.stringify(choice),
      text: `${groupText(choice.group, t)}: ${choiceText(choice, t)}`,
      without: {
        ...filter,
        qualifiers: filter.qualifiers.filter(c => !sameChoice(c, choice)),
      },
    })),
    ...(['hasNotes', 'openEnded'] as const)
      .filter(flag => filter[flag])
      .map(flag => ({
        key: flag,
        text: t(`timeline.filter.${flag}`),
        without: { ...filter, [flag]: false },
      })),
  ]
}

/** The filter on one line: `Build up, Press · Outcome: Won, Lost`. */
export function filterSummary(filter: TimelineFilter, t: TFunction): string {
  const groups = new Map<string | null, string[]>()
  for (const choice of filter.qualifiers)
    groups.set(choice.group, [
      ...(groups.get(choice.group) ?? []),
      choiceText(choice, t),
    ])
  return [
    filter.codes.map(code => codeText(code, t)).join(', '),
    ...[...groups].map(
      ([group, texts]) => `${groupText(group, t)}: ${texts.join(', ')}`
    ),
    filter.hasNotes && t('timeline.filter.hasNotes'),
    filter.openEnded && t('timeline.filter.openEnded'),
  ]
    .filter(Boolean)
    .join(' · ')
}
