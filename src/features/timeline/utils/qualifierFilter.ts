import type { Annotation } from '@/lib/bindings'
import type { QualifierOrder } from './qualifierOrder'

/**
 * One choice of the Timeline's qualifier filter: a text of a group, or with
 * `text: null` the group's "none" — annotations without a qualifier of it.
 * `group: null` stands for the qualifiers without a group.
 */
export interface QualifierChoice {
  group: string | null
  text: string | null
}

export function sameChoice(a: QualifierChoice, b: QualifierChoice): boolean {
  return a.group === b.group && a.text === b.text
}

/** `choices` with `choice` added, or removed when it is already there. */
export function toggledChoice(
  choices: QualifierChoice[],
  choice: QualifierChoice
): QualifierChoice[] {
  return choices.some(c => sameChoice(c, choice))
    ? choices.filter(c => !sameChoice(c, choice))
    : [...choices, choice]
}

/**
 * Whether an annotation passes the filter: choices of one group combine with
 * OR, groups with AND. Without choices every annotation passes.
 */
export function matchesQualifierFilter(
  annotation: Annotation,
  choices: QualifierChoice[]
): boolean {
  const byGroup = new Map<string | null, QualifierChoice[]>()
  for (const choice of choices)
    byGroup.set(choice.group, [...(byGroup.get(choice.group) ?? []), choice])
  for (const [group, groupChoices] of byGroup) {
    const texts = annotation.qualifiers
      .filter(qualifier => (qualifier.group ?? null) === group)
      .map(qualifier => qualifier.text)
    const passes = groupChoices.some(choice =>
      choice.text === null ? texts.length === 0 : texts.includes(choice.text)
    )
    if (!passes) return false
  }
  return true
}

export interface QualifierOptionGroup {
  group: string | null
  texts: string[]
}

/**
 * What the filter offers: the qualifiers of `annotations` — those the FIFA row
 * filter leaves on the Timeline — and the chosen ones, so that a choice no
 * annotation carries any more can still be undone.
 */
export function qualifierOptions(
  annotations: Annotation[],
  choices: QualifierChoice[],
  order: QualifierOrder
): QualifierOptionGroup[] {
  const groups = new Map<string | null, Set<string>>()
  const textsOf = (group: string | null) => {
    let texts = groups.get(group)
    if (!texts) {
      texts = new Set()
      groups.set(group, texts)
    }
    return texts
  }
  for (const annotation of annotations)
    for (const qualifier of annotation.qualifiers)
      textsOf(qualifier.group ?? null).add(qualifier.text)
  for (const choice of choices) {
    const texts = textsOf(choice.group)
    if (choice.text !== null) texts.add(choice.text)
  }
  return [...groups.entries()]
    .sort(([a], [b]) => order.compareGroups(a, b))
    .map(([group, texts]) => ({
      group,
      texts: [...texts].sort((a, b) => order.compareTexts(group, a, b)),
    }))
}
