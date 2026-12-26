import { timeLabel } from './matchTime'
import type { TFunction } from 'i18next'
import type { FifaRowKind } from '@/lib/bindings'
import {
  teamLabel,
  type TeamNames,
} from '@/features/annotation/utils/annotationTeam'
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

/** For a searched list: every word typed must occur in the keywords; equal
 *  scores keep the list's order. */
export function matchWords(
  _value: string,
  search: string,
  keywords: string[] = []
): number {
  const text = keywords.join(' ').toLowerCase()
  return search
    .toLowerCase()
    .split(/\s+/)
    .every(word => text.includes(word))
    ? 1
    : 0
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
  t: TFunction,
  names: TeamNames = {}
): FilterPart[] {
  return [
    ...(filter.sources
      ? [
          {
            key: 'sources',
            text: filter.sources.map(s => sourceName(s, t)).join(', '),
            without: { ...filter, sources: undefined },
          },
        ]
      : []),
    ...(filter.team
      ? [
          {
            key: 'team',
            text: teamLabel(t, filter.team, names),
            without: { ...filter, team: undefined },
          },
        ]
      : []),
    ...(filter.time && filter.time !== 'all'
      ? [
          {
            key: 'time',
            text: timeLabel(filter.time, t),
            without: { ...filter, time: 'all' as const },
          },
        ]
      : []),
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
