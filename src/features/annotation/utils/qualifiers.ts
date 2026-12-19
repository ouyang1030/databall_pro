import type { CodeButton, CodeWindowLayout, Qualifier } from '@/lib/bindings'

/** A button that attaches a qualifier instead of recording an annotation. */
export function isQualifierButton(button: CodeButton): boolean {
  return button.buttonType === 'qualifier'
}

/** The qualifier a qualifier button attaches, as it is stored: trimmed, with
 *  a blank group as none. */
export function buttonQualifier(button: CodeButton): Qualifier {
  const group = button.qualifierGroup?.trim()
  return { group: group ? group : null, text: button.label.trim() }
}

export function sameQualifier(a: Qualifier, b: Qualifier): boolean {
  return (a.group ?? null) === (b.group ?? null) && a.text === b.text
}

/** `group: text`, or the text alone. */
export function qualifierLabel(qualifier: Qualifier): string {
  return qualifier.group
    ? `${qualifier.group}: ${qualifier.text}`
    : qualifier.text
}

/** Whether the layout makes a named qualifier group single choice: an
 *  annotation then keeps one qualifier of it. Every other group, and
 *  qualifiers without a group, are multiple choice. */
export function isSingleGroup(
  layout: CodeWindowLayout | null | undefined,
  group: string | null
): boolean {
  return (
    group !== null &&
    !!layout?.qualifierGroups?.some(g => g.name === group && g.single)
  )
}

/** A qualifier added last — after the others of its group are removed, in a
 *  single-choice group. */
export function addedQualifier(
  current: Qualifier[],
  qualifier: Qualifier,
  single: boolean
): Qualifier[] {
  const kept = single
    ? current.filter(q => (q.group ?? null) !== (qualifier.group ?? null))
    : current
  return [...kept, qualifier]
}

/** A target's qualifiers after a qualifier button press: the qualifier
 *  removed when the target has it, otherwise added as `addedQualifier` does. */
export function toggledQualifiers(
  current: Qualifier[],
  qualifier: Qualifier,
  single: boolean
): Qualifier[] {
  if (current.some(q => sameQualifier(q, qualifier)))
    return current.filter(q => !sameQualifier(q, qualifier))
  return addedQualifier(current, qualifier, single)
}

/** Qualifiers for a tooltip: the first `max` joined, then how many more. */
export function qualifierSummary(qualifiers: Qualifier[], max = 8): string {
  const shown = qualifiers.slice(0, max).map(qualifierLabel)
  if (qualifiers.length > max) shown.push(`+${qualifiers.length - max}`)
  return shown.join(' · ')
}
