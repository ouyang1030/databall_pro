import type { CodeButton, Qualifier } from '@/lib/bindings'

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

/**
 * A target's qualifiers after a qualifier button press: the qualifier removed
 * when the target has it, otherwise added last — after the target's other
 * qualifiers of its group are removed, when the button replaces its group.
 */
export function toggledQualifiers(
  current: Qualifier[],
  qualifier: Qualifier,
  replacesGroup: boolean
): Qualifier[] {
  if (current.some(q => sameQualifier(q, qualifier)))
    return current.filter(q => !sameQualifier(q, qualifier))
  const kept = replacesGroup
    ? current.filter(q => (q.group ?? null) !== (qualifier.group ?? null))
    : current
  return [...kept, qualifier]
}

/** Qualifiers for a tooltip: the first `max` joined, then how many more. */
export function qualifierSummary(qualifiers: Qualifier[], max = 8): string {
  const shown = qualifiers.slice(0, max).map(qualifierLabel)
  if (qualifiers.length > max) shown.push(`+${qualifiers.length - max}`)
  return shown.join(' · ')
}
